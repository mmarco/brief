/**
 * The reaction request IPC (add-emoji-reactions-and-picker D2). The renderer sends a new request ID, a record ID, one
 * emoji and the action that the user chose. Main resolves the record to its account (requireChatAccount), checks the
 * source's `reactions` capability, the emoji and the source writer's own check, accepts the request in the journal and
 * hands a new row to the writer one time. The account and the target are checked again inside the write that accepts
 * the request. A repeated request ID, or a second request for an unresolved reaction, sends nothing more. Dismiss
 * deletes a failed or not-confirmed request and sends nothing. Every change of a record's requests announces
 * `onMessageReactionsChanged` with its record ID, through the registry's `announce` that the writers share.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../../db/index';
import { requireChatAccount } from '../../db/chat/chatLocalState';
import {
  acceptReactionRequest,
  dismissReactionRequest,
  reactionRequest,
  reactionRequestsFor,
  reactionTarget,
  settleReactionRequest,
  type ReactionTarget,
} from '../../db/reactions/reactionRequests';
import { whatsappStoredReactionEmoji } from '../../db/whatsapp/whatsappInspection';
import { reactionName, slackEmojiListed, slackStoredReactionNames } from '../../db/slack/slackEmoji';
import { writeWithoutHolding } from '../../db/writeRetry';
import { CHAT_CAPABILITIES, isChatSource } from '../../shared/web/chat';
import { replaceSlackEmoji, slackEmoji, slackNameOf } from '../../shared/web/sourceBody/slackEmoji';
import { SLACK_EMOJI_SKIN_TONES } from '../../shared/web/sourceBody/slackEmojiData';
import {
  withoutVariationSelector as bare,
  type MessageReactionArgs,
  type MessageReactionResult,
  type ReactionEmoji,
  type ReactionReason,
} from '../../shared/web/messageReactions';
import { readErrorCode } from '../workers/reader-protocol';
import type { DomainHandlers } from './registry';
import type { ReactionWriterRegistry } from '../reactions/reactionWriters';
import { liveTestActionRefusal } from '../liveTestGuard';
import { messageAudience } from '../liveTestRecipients';

export interface MessageReactionsIpcDeps {
  db: () => Db | null | undefined;
  /** The source writers and the shared `onMessageReactionsChanged` channel (`writers.announce`). */
  writers: ReactionWriterRegistry;
  now?: () => number;
}

const refuse = (reason: ReactionReason): MessageReactionResult => ({ ok: false, reason });
const OK: MessageReactionResult = { ok: true };
/** One fully-qualified emoji as Unicode recommends it for general interchange (keycaps, flags, tones, sequences). */
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');

/** The character a stored Slack reaction name shows, or null for a custom name. */
function slackChar(name: string): string | null {
  const shown = replaceSlackEmoji(`:${name}:`);
  return shown.startsWith(':') ? null : shown;
}

/**
 * The Slack name to store and send for the emoji the user chose on a Slack record, or null when there is none.
 * A character takes the name of an existing chip that shows the same character (Slack can store `thumbsup` where the
 * picker's character gives `+1`), else its own Slack name. A name is a stored chip's exact name, a standard name
 * (with a valid skin tone), or a custom name that the record's own account lists now.
 */
function slackReactionNameFor(db: Db, target: ReactionTarget, emoji: ReactionEmoji): string | null {
  const stored = slackStoredReactionNames(db, target.recordId);
  if ('char' in emoji) {
    const wanted = bare(emoji.char);
    const chip = stored.find((name) => {
      const shown = slackChar(name);
      return shown !== null && bare(shown) === wanted;
    });
    return chip ?? slackNameOf(emoji.char) ?? slackNameOf(wanted);
  }
  const name = emoji.slackName;
  if (stored.includes(name)) return name;
  const base = reactionName(name);
  if (slackEmoji(base) !== null) {
    if (base === name) return name;
    const tone = /^::skin-tone-[2-6]$/.test(name.slice(base.length));
    return tone && Object.hasOwn(SLACK_EMOJI_SKIN_TONES, base) ? name : null;
  }
  return base === name && slackEmojiListed(db, target.accountId, name) ? name : null;
}

/**
 * The journal's emoji for a WhatsApp record: the stored form of a reaction the message already has when the character
 * matches it without U+FE0F, else one standard emoji character. A Slack name is never one.
 */
function whatsappEmojiFor(db: Db, target: ReactionTarget, emoji: ReactionEmoji): string | null {
  if (!('char' in emoji)) return null;
  const wanted = bare(emoji.char);
  const chip = whatsappStoredReactionEmoji(db, target.recordId).find((stored) => bare(stored) === wanted);
  return chip ?? (ONE_EMOJI.test(emoji.char) ? emoji.char : null);
}

/** Why the account or the target no longer takes the request, or null. Runs again inside the accepting write. */
function targetRefusal(db: Db, recordId: string, expected?: ReactionTarget): ReactionReason | null {
  const target = reactionTarget(db, recordId);
  if (!target || !target.live) return 'target-unavailable';
  if (target.source !== 'slack' && target.source !== 'whatsapp') return 'reactions-unsupported';
  try {
    requireChatAccount(db, target.source, target.accountId);
  } catch {
    return 'account-unavailable';
  }
  if (expected && (target.accountId !== expected.accountId || target.generation !== expected.generation))
    return 'account-unavailable';
  return null;
}

export function createMessageReactionsIpc(deps: MessageReactionsIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('reactions-unavailable');
    return db;
  };
  /** Every failure that is not a refusal reaches the window as a code, never a message that could carry text. */
  const safe = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw new Error(readErrorCode(error));
    }
  };

  const dismiss = async (db: Db, args: MessageReactionArgs): Promise<MessageReactionResult> => {
    const row = reactionRequest(db, args.requestId);
    if (!row) return OK;
    if (row.record_id !== args.recordId) return refuse('target-unavailable');
    const removed = await writeWithoutHolding(db, () => {
      const current = reactionRequest(db, args.requestId);
      return current?.record_id === args.recordId && dismissReactionRequest(db, args.requestId);
    });
    if (!removed) return reactionRequest(db, args.requestId) ? refuse('not-dismissable') : OK;
    deps.writers.announce(args.recordId);
    return OK;
  };

  const request = async (db: Db, args: MessageReactionArgs & { action: 'add' | 'remove' }) => {
    const target = reactionTarget(db, args.recordId);
    if (!target) return refuse('target-unavailable');
    const source = target.source;
    if (!isChatSource(source) || !CHAT_CAPABILITIES[source].reactions || source === 'imessage' || source === 'teams')
      return refuse('reactions-unsupported');
    const refusal = targetRefusal(db, target.recordId);
    if (refusal) return refuse(refusal);
    const repeated = reactionRequest(db, args.requestId);
    if (repeated) return repeated.record_id === args.recordId ? OK : refuse('target-unavailable');
    const emoji =
      source === 'slack' ? slackReactionNameFor(db, target, args.emoji) : whatsappEmojiFor(db, target, args.emoji);
    if (emoji === null) return refuse('unknown-emoji');
    const writer = deps.writers.writer(source);
    if (!writer) return refuse('helper-unavailable');
    const available = writer.canReact(db, target.recordId);
    if (!available.ok) return refuse(available.reason);
    // The live test send guard (add-personal-test-profiles D12): the conversation's members see a reaction, so only a
    // direct conversation with an allowlisted party passes; a group is refused. It never counts against the send limit.
    const guarded = liveTestActionRefusal(messageAudience(db, source, target.recordId, target.accountId));
    if (guarded) return refuse(guarded);
    const binding = [source, target.accountId, target.generation, target.recordId, emoji, args.action];
    const result = await writeWithoutHolding(db, () => {
      // The checks above ran before the write lock: the account or the message can change while it waits.
      const late = targetRefusal(db, target.recordId, target);
      if (late) return { late };
      return acceptReactionRequest(
        db,
        {
          id: args.requestId,
          source,
          account_id: target.accountId,
          generation: target.generation,
          record_id: target.recordId,
          emoji,
          action: args.action,
          authorization_id: randomUUID(),
          request_digest: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
          created_at: now(),
        },
        // WhatsApp keeps one own reaction for each message: one unresolved request for each message (D1).
        { onePerRecord: source === 'whatsapp' },
      );
    });
    if ('late' in result) return refuse(result.late);
    if ('refused' in result) {
      // The same reaction asked for again while it is unresolved (a double click) is the request that already
      // stands. Any other request is not sent while one is unresolved.
      const same = (reactionRequestsFor(db, [target.recordId]).get(target.recordId) ?? []).some(
        (r) => r.state !== 'failed' && r.emoji === emoji && r.action === args.action,
      );
      return same ? OK : refuse('request-pending');
    }
    if (!result.created) return result.row.record_id === args.recordId ? OK : refuse('target-unavailable');
    deps.writers.announce(target.recordId);
    try {
      writer.dispatch(result.row);
    } catch {
      // The writer broke its contract: the request is not sent, and the user sees why (D1).
      await writeWithoutHolding(db, () =>
        settleReactionRequest(db, result.row.id, { failed: 'not-dispatched' }, now()),
      );
      deps.writers.announce(target.recordId);
    }
    return OK;
  };

  return {
    messageReactionAction: (_e, args) =>
      safe(async (): Promise<MessageReactionResult> => {
        const db = need();
        return args.action === 'dismiss'
          ? dismiss(db, args)
          : request(db, args as MessageReactionArgs & { action: 'add' | 'remove' });
      }),
  } satisfies DomainHandlers;
}
