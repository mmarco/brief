/**
 * WhatsApp writes through WA-JS in Brief's leased Chrome page. The existing send worker owns authorization,
 * durable attempts, and retries. This port checks the live account and exact target before each WA-JS call,
 * records dispatch evidence, sends once, and confirms the provider result by reading the same chat.
 * Ambiguous outcomes remain uncertain. Status reads never send. Group creation is unavailable.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { WHATSAPP_MAX_FILE_BYTES } from '../../../shared/web/whatsappCompose';
import { nodeIdMatches } from '../../../shared/node/fileNodeId';
import type { Page } from '../../../shared/node/browser-session/attach';
import { bareJid } from '../source-mapper';
import type { WhatsappMapperReader } from '../source-connector';
import {
  digestBriefRequest,
  WHATSAPP_GROUP_CREATION_UNAVAILABLE,
  type BriefSendRequest,
  type WhatsappHelperOutcome,
  type WhatsappOperationLookup,
  type WhatsappRecipientCheckInput,
  type WhatsappRecipientCheckResult,
} from '../send-protocol';
import type { WhatsappMessageReader, WhatsappMessageRow, WhatsappReactionRow } from '../rows';
import { createWhatsappPage, type WhatsappPageOptions } from './client';
import { parseDataId, parsePrePlainText, preName, recordJid, WHATSAPP_WEB, type WhatsappMessageRaw } from './shapes';

export interface WhatsappBrowserPortOptions extends WhatsappPageOptions {
  /** The request an operation sent, from Brief's own journal: a status read after a restart looks for it. */
  requestFor?(operationId: string): BriefSendRequest | null;
  /**
   * Records dispatch evidence durably before the one WA-JS send. A throw stops the send before dispatch.
   */
  recordDispatch?(operationId: string, evidence: WhatsappDispatchEvidence): void;
  /** The dispatch evidence that a write recorded for the operation (also in an earlier worker life); null without it. */
  dispatchFor?(operationId: string): WhatsappDispatchEvidence | null;
  /** How long a write waits for WhatsApp's confirmation in the chat. Default 30 s. */
  confirmTimeoutMs?: number;
}

/**
 * What a send knew at dispatch: the chat, message IDs seen before the call, and dispatch time.
 */
export interface WhatsappDispatchEvidence {
  chatJid: string;
  before: string[];
  providerKey?: string;
  dispatchedAt: number;
}

/** The provider clock can differ from Brief's clock. */
const DISPATCH_CLOCK_SLACK_MS = 2 * 60_000;

/** What a write and a status read of the port give the workers. */
export interface WhatsappBrowserPort {
  executeOperation(request: BriefSendRequest, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
  operationStatus(lookup: WhatsappOperationLookup, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
  status(): Promise<{ authenticated: boolean; linkedJid?: string }>;
  verifyRecipients(
    request: WhatsappRecipientCheckInput,
    opts?: { signal?: AbortSignal },
  ): Promise<WhatsappRecipientCheckResult>;
  /** The messages the port's last reads saw, as the mapper reads them: the reaction read-back. */
  readonly held: WhatsappMapperReader & Pick<WhatsappMessageReader, 'message'>;
  /** Reads one chat into `held` (a status read): nothing is sent. False when the page does not show the chat. */
  refresh(chatJid: string): Promise<boolean>;
}

/** The page's form of a record JID: users are `@c.us` in the page. */
export function pageJidOf(jid: string): string {
  return jid.endsWith('@s.whatsapp.net') ? `${jid.slice(0, -'@s.whatsapp.net'.length)}@c.us` : jid;
}

const withoutSelector = (emoji: string): string => emoji.replace(/️/g, '');
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The results of this worker's writes, by operation: a status read in the same worker life answers from here. */
const ledger = new Map<string, WhatsappHelperOutcome>();

export function createWhatsappBrowserPort(page: Page, o: WhatsappBrowserPortOptions): WhatsappBrowserPort {
  const wa = createWhatsappPage(page, o, 'composer');
  const confirmMs = o.confirmTimeoutMs ?? 30_000;
  const now = o.now ?? Date.now;
  /** The rows the last reads saw, by chat. */
  const seen = new Map<string, Map<string, { raw: WhatsappMessageRaw; row: WhatsappMessageRow | null }>>();
  const names = new Map<string, string>();
  /** The phone digits of each linked id in the page's contact table, read when a target chat opens. */
  let phones = new Map<string, string>();

  const outcome = (
    request: Pick<BriefSendRequest, 'operationId'> & { requestDigest: string },
    state: WhatsappHelperOutcome['state'],
    extra: Partial<WhatsappHelperOutcome> = {},
  ): WhatsappHelperOutcome => {
    const result = { operationId: request.operationId, state, requestDigest: request.requestDigest, ...extra };
    ledger.set(request.operationId, result);
    return result;
  };

  /** The own "message yourself" chat's id as the page lists it (`<lid>@lid`), from local storage; null without it. */
  async function ownChatJid(): Promise<string | null> {
    const stored = await page
      .evaluate(
        (key: string) =>
          (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage.getItem(key),
        WHATSAPP_WEB.ownLidKey,
      )
      .catch(() => null);
    let value: unknown = null;
    try {
      value = stored ? JSON.parse(stored) : null;
    } catch {
      value = null;
    }
    const m = typeof value === 'string' ? /^(\d{1,24})(?::\d{1,4})?@lid$/.exec(value) : null;
    return m ? `${m[1]}@lid` : null;
  }

  /**
   * The target chat's chat list entry, opened; null when the page shows no such chat. The real page lists the own
   * "message yourself" chat by its own id (`@lid`), never by the number: a write to the own number opens the 1 row
   * that the page marks as the user's own chat, and only when its chat id is the page's own id.
   */
  async function verifiedNumber(jid: string): Promise<boolean> {
    return page.evaluate(
      async (input) => {
        const wpp = (globalThis as unknown as { WPP?: WppWrite }).WPP;
        if (!wpp?.conn || !wpp.contact || wpp.conn.getMyUserWid()?.user !== input.own) return false;
        const found = await wpp.contact.queryExists(input.jid);
        return found?.wid?._serialized === input.jid;
      },
      { jid, own: bareJid(o.ownJid).split('@')[0]! },
    );
  }

  async function openTarget(targetJid: string): Promise<{ jid: string; name: string } | null> {
    await wa.ensureApp();
    const list = await wa.readChatList();
    const read = await wa.readLidPhones();
    if (read.size > 0) phones = read;
    let chat: (typeof list)[number] | undefined;
    if (bareJid(targetJid) === bareJid(o.ownJid)) {
      const own = await ownChatJid();
      const selfRows = list.filter((c) => c.self);
      if (!own || selfRows.length !== 1 || selfRows[0]?.pageJid !== own) return null;
      chat = selfRows[0];
    } else chat = list.find((c) => c.pageJid === pageJidOf(targetJid) && c.kind !== 'skip');
    if (!chat && /^\d{6,16}@(?:c\.us|s\.whatsapp\.net)$/.test(targetJid)) {
      const pageJid = pageJidOf(targetJid);
      if (await verifiedNumber(pageJid)) {
        await wa.openChat(targetJid, targetJid.split('@')[0]!);
        return { jid: targetJid, name: targetJid.split('@')[0]! };
      }
    }
    if (!chat) return null;
    await wa.openChat(chat.jid, chat.name);
    return { jid: chat.jid, name: chat.name };
  }

  /** The time of a rendered message: the key's `t`, else the time label of `data-pre-plain-text`. */
  const timeOf = (raw: WhatsappMessageRaw): number | null =>
    raw.ts ?? (raw.pre === null ? null : (parsePrePlainText(raw.pre)?.ts ?? null));

  /** The rendered rows of the open chat, remembered for the read-back. */
  async function rows(chatJid: string, chatName: string): Promise<WhatsappMessageRaw[]> {
    const read = (await wa.readOpenChat(chatJid)).rows;
    const byId = seen.get(chatJid) ?? new Map();
    for (const raw of read) {
      const id = parseDataId(raw.dataId);
      if (!id) continue;
      byId.set(id.id, { raw, row: toRow(chatJid, chatName, raw) });
    }
    seen.set(chatJid, byId);
    return read;
  }

  function toRow(chatJid: string, chatName: string, raw: WhatsappMessageRaw): WhatsappMessageRow | null {
    const id = parseDataId(raw.dataId);
    const ts = timeOf(raw);
    if (!id || ts === null || raw.deleted || raw.skipped) return null;
    // The time comes from the key; the name from `data-pre-plain-text`, whose date order follows the language.
    const pre = { ts, name: raw.pre === null ? '' : (preName(raw.pre) ?? '') };
    const group = chatJid.endsWith('@g.us');
    const sender = id.fromMe ? null : group && id.participant ? recordJid(id.participant) : group ? null : chatJid;
    if (sender && pre.name) names.set(bareJid(sender), pre.name);
    return {
      rowid: 0,
      chat_jid: chatJid,
      chat_kind: group ? 'group' : 'dm',
      chat_name: chatName,
      msg_id: id.id,
      sender_jid: sender,
      sender_name: id.fromMe ? null : pre.name || null,
      ts: pre.ts,
      from_me: id.fromMe ? 1 : 0,
      text: raw.media ? null : (raw.text ?? ''),
      quoted_msg_id: raw.quoted,
      is_forwarded: raw.forwarded ? 1 : 0,
      reaction_to_id: null,
      reaction_emoji: null,
      media_type: raw.media?.type ?? null,
      media_caption: raw.media ? raw.text || null : null,
      filename: raw.media?.filename ?? null,
      mime_type: raw.media?.mime ?? null,
      downloadable: raw.media ? 1 : 0,
      file_length: raw.media?.size ?? null,
      media_unavailable_at: null,
      revoked: 0,
      deleted_for_me: 0,
      deleted_at: null,
      deletion_reason: null,
      payload_purged_at: null,
      edited: raw.edited ? 1 : 0,
      edited_ts: raw.edited ? pre.ts : 0,
      is_poll: 0,
      album_key: raw.media ? (raw.album ?? null) : null,
      hd_of_key: raw.media ? (raw.hdOf ?? null) : null,
    };
  }

  const held: WhatsappBrowserPort['held'] = {
    message: (chatJid, msgId) => seen.get(chatJid)?.get(msgId)?.row ?? undefined,
    reactions: (chatJid): WhatsappReactionRow[] =>
      [...(seen.get(chatJid)?.values() ?? [])].flatMap(({ raw, row }) =>
        row
          ? raw.reactions.map((r, i) => ({
              msg_id: `${row.msg_id}:r${i}`,
              reaction_to_id: row.msg_id,
              sender_jid: r.from === 'me' ? null : recordJid(r.from.includes('@') ? r.from : r.from + '@c.us'),
              from_me: r.from === 'me' ? 1 : 0,
              emoji: r.emoji,
              ts: row.ts,
              rowid: i,
            }))
          : [],
      ),
    groupMembers: (groupJid) =>
      [
        ...new Set(
          [...(seen.get(groupJid)?.values() ?? [])].flatMap(({ row }) => (row?.sender_jid ? [row.sender_jid] : [])),
        ),
      ].sort(),
    phoneOf: (jid) => {
      const digits = phones.get(bareJid(jid));
      return digits ? `${digits}@s.whatsapp.net` : null;
    },
    contactName: (jid) => {
      const name = names.get(bareJid(jid));
      return name ? { jid, full_name: null, first_name: null, business_name: null, push_name: name } : undefined;
    },
  };

  /** Find the exact source key of a message in this chat before a quote or reaction. */
  function keyOf(read: WhatsappMessageRaw[], id: string, chatJid: string): string | null {
    const matches = read.filter((raw) => {
      const key = parseDataId(raw.dataId);
      return key?.id === id && recordJid(key.chat) === recordJid(chatJid) && !raw.deleted && !raw.skipped;
    });
    return matches.length === 1 ? matches[0]!.dataId : null;
  }

  function senderOf(read: WhatsappMessageRaw[], key: string, chatJid: string): string | null {
    const raw = read.find((r) => r.dataId === key);
    const parsed = raw ? parseDataId(raw.dataId) : null;
    if (!parsed) return null;
    if (parsed.fromMe) return o.ownJid;
    if (chatJid.endsWith('@g.us')) return parsed.participant ? recordJid(parsed.participant) : null;
    return recordJid(chatJid);
  }

  function mentionsOf(request: BriefSendRequest): string[] | null {
    const text = request.text ?? '';
    const mentions = (request.mentions ?? []).map(pageJidOf);
    if (new Set(mentions).size !== mentions.length) return null;
    // The composer validates the selected spans before authorization. Their labels
    // may be names. Only pass the authorized identities, with auto-detection off.
    if (mentions.length && !text.includes('@')) return null;
    if (mentions.some((jid) => !/^[0-9]{5,24}@(c\.us|lid)$/.test(jid))) return null;
    return mentions;
  }

  /** The page returns a phase so a pre-dispatch rejection never becomes an uncertain send. */
  type DispatchResult = { phase: 'before'; reason: string } | { phase: 'after'; id: string | null; ack: number | null };
  type WppWrite = {
    conn: { getMyUserWid(): { user: string } | null };
    chat: {
      get(jid: string): { id: { _serialized: string } } | undefined;
      generateMessageID(jid: string): Promise<{ _serialized: string }>;
      getMessageById(
        id: string,
      ): Promise<{ id: { _serialized: string }; type: string; isViewOnce?: boolean; isEphemeral?: boolean } | null>;
      sendTextMessage(
        jid: string,
        text: string,
        options: Record<string, unknown>,
      ): Promise<{ id: string; ack: number }>;
      sendFileMessage(jid: string, file: File, options: Record<string, unknown>): Promise<{ id: string; ack: number }>;
      sendReactionToMessage(id: string, emoji: string | false): Promise<unknown>;
    };
    contact: { queryExists(jid: string): Promise<{ wid: { _serialized: string } } | null> };
  };

  // Generate once. WA-JS accepts the serialized key as messageId and reconstructs
  // the provider object in the page. Never pass a model across the page boundary.
  async function reserve(operationId: string, jid: string, before: Set<string>) {
    const providerKey = await page.evaluate(
      async ({ id, expected }) => {
        const w = (globalThis as unknown as { WPP: WppWrite }).WPP;
        if (w.conn.getMyUserWid()?.user !== expected) return null;
        return (await w.chat.generateMessageID(id))._serialized;
      },
      { id: pageJidOf(jid), expected: bareJid(o.ownJid).split('@')[0]! },
    );
    if (providerKey === null) return null;
    const key = parseDataId(providerKey);
    if (!key || !key.fromMe || key.chat !== pageJidOf(jid) || before.has(key.id)) throw Error('provider-key');
    o.recordDispatch?.(operationId, { chatJid: jid, before: [...before], dispatchedAt: now(), providerKey });
    return providerKey;
  }

  async function dispatch(input: {
    kind: 'text' | 'file' | 'reaction';
    chatJid: string;
    expectedNumber: string;
    providerKey?: string;
    text?: string;
    quoteKey?: string | null;
    targetKey?: string | null;
    mentions?: string[];
    emoji?: string;
    bytes?: string;
    filename?: string;
    mime?: string;
    presentation?: string;
  }): Promise<DispatchResult> {
    return page.evaluate(async (v): Promise<DispatchResult> => {
      const wpp = (globalThis as unknown as { WPP?: WppWrite }).WPP;
      if (!wpp?.conn || !wpp.chat) return { phase: 'before', reason: 'page-unavailable' };
      const own = wpp.conn.getMyUserWid();
      if (!own || own.user !== v.expectedNumber) return { phase: 'before', reason: 'account-mismatch' };
      const chat = wpp.chat.get(v.chatJid);
      if (chat && chat.id._serialized !== v.chatJid) return { phase: 'before', reason: 'target-unavailable' };
      if (!chat) {
        if (!/^\d{6,16}@c\.us$/.test(v.chatJid)) return { phase: 'before', reason: 'target-unavailable' };
        const found = await wpp.contact.queryExists(v.chatJid);
        if (found?.wid?._serialized !== v.chatJid) return { phase: 'before', reason: 'target-unavailable' };
      }
      const matches = async (key: string) => {
        const msg = await wpp.chat.getMessageById(key);
        return msg?.id?._serialized === key && msg.type !== 'revoked' && !msg.isEphemeral && !msg.isViewOnce;
      };
      if (v.quoteKey && !(await matches(v.quoteKey))) return { phase: 'before', reason: 'target-unavailable' };
      if (v.kind === 'reaction') {
        if (!v.targetKey || !(await matches(v.targetKey))) return { phase: 'before', reason: 'target-unavailable' };
        try {
          if (wpp.conn.getMyUserWid()?.user !== v.expectedNumber)
            return { phase: 'before', reason: 'account-mismatch' };
          await wpp.chat.sendReactionToMessage(v.targetKey, v.emoji || false);
          return { phase: 'after', id: v.targetKey, ack: null };
        } catch {
          return { phase: 'after', id: null, ack: null };
        }
      }
      if (!v.providerKey || wpp.conn.getMyUserWid()?.user !== v.expectedNumber)
        return { phase: 'before', reason: 'not-dispatched' };
      const options: Record<string, unknown> = {
        messageId: v.providerKey,
        quotedMsg: v.quoteKey ?? undefined,
        mentionedList: v.mentions ?? [],
        detectMentioned: false,
        markIsRead: false,
        waitForAck: true,
        delay: 0,
      };
      try {
        const result =
          v.kind === 'text'
            ? await wpp.chat.sendTextMessage(v.chatJid, v.text ?? '', { ...options, linkPreview: false })
            : await wpp.chat.sendFileMessage(
                v.chatJid,
                new File([Uint8Array.from(atob(v.bytes ?? ''), (s) => s.charCodeAt(0))], v.filename ?? '', {
                  type: v.mime ?? 'application/octet-stream',
                }),
                {
                  ...options,
                  type: v.presentation,
                  caption: v.text ?? '',
                  filename: v.filename,
                  mimetype: v.mime,
                },
              );
        return {
          phase: 'after',
          id: typeof result?.id === 'string' ? result.id : null,
          ack: typeof result?.ack === 'number' ? result.ack : null,
        };
      } catch {
        return { phase: 'after', id: null, ack: null };
      }
    }, input);
  }

  /** The new own message after a dispatch: confirmed when WhatsApp acknowledged it, else null. */
  async function confirmNew(
    chat: { jid: string; name: string },
    before: ReadonlySet<string>,
    matches: (raw: WhatsappMessageRaw) => boolean,
    signal: AbortSignal,
  ): Promise<{ id: string; ts: number; raw: WhatsappMessageRaw } | null> {
    const deadline = Date.now() + confirmMs;
    for (;;) {
      if (signal.aborted) return null;
      const fresh = (await rows(chat.jid, chat.name).catch(() => [])).filter((raw) => {
        const id = parseDataId(raw.dataId);
        return !!id && id.fromMe && !before.has(id.id) && matches(raw);
      });
      const done = fresh.filter((raw) => !raw.pending);
      if (fresh.length === 1 && done.length === 1) {
        const raw = done[0]!;
        const ts = timeOf(raw);
        return ts === null ? null : { id: parseDataId(raw.dataId)!.id, ts, raw };
      }
      // More than 1 new matching message is not one send's evidence.
      if (fresh.length > 1 || Date.now() > deadline) return null;
      await delay(100);
    }
  }

  async function sendText(request: BriefSendRequest & { requestDigest: string }, signal: AbortSignal) {
    let chat: { jid: string; name: string } | null;
    let before: Set<string>;
    let quoteKey: string | null = null;
    const mentions = mentionsOf(request);
    if (!mentions) return outcome(request, 'failed-before-dispatch', { reason: 'mention-unavailable' });
    try {
      chat = await openTarget(request.targetJid ?? '');
      if (!chat) return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      const read = await rows(chat.jid, chat.name);
      before = new Set(read.flatMap((r) => parseDataId(r.dataId)?.id ?? []));
      if (request.quote) {
        quoteKey = keyOf(read, request.quote.messageId, chat.jid);
        if (
          !quoteKey ||
          bareJid(request.quote.chatJid) !== bareJid(request.targetJid ?? '') ||
          bareJid(senderOf(read, quoteKey, chat.jid) ?? '') !== bareJid(request.quote.senderJid)
        )
          return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      }
    } catch {
      return outcome(request, 'failed-before-dispatch', { reason: 'page-unavailable' });
    }
    if (signal.aborted) return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    let providerKey: string;
    try {
      const key = await reserve(request.operationId, chat.jid, before);
      if (!key) return outcome(request, 'failed-before-dispatch', { reason: 'account-mismatch' });
      providerKey = key;
      if (signal.aborted) return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    } catch {
      return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    }
    let sent: DispatchResult;
    try {
      sent = await dispatch({
        kind: 'text',
        chatJid: pageJidOf(chat.jid),
        expectedNumber: bareJid(o.ownJid).split('@')[0]!,
        providerKey,
        text: request.text ?? '',
        quoteKey,
        mentions,
      });
    } catch {
      return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
    }
    if (sent.phase === 'before') return outcome(request, 'failed-before-dispatch', { reason: sent.reason });
    if (sent.id && sent.id !== providerKey) return outcome(request, 'uncertain', { reason: 'not-confirmed' });
    if (!sent.id) return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
    const confirmed = await confirmNew(
      chat,
      before,
      (raw) =>
        (raw.text ?? '') === (request.text ?? '') &&
        raw.media === null &&
        raw.quoted === (request.quote?.messageId ?? null) &&
        raw.dataId === sent.id,
      signal,
    );
    if (!confirmed) return outcome(request, 'uncertain', { reason: 'not-confirmed' });
    return outcome(request, 'acknowledged', {
      nativeId: confirmed.id,
      envelope: textEnvelope(request, confirmed.id, confirmed.ts, o.ownJid),
    });
  }

  async function react(request: BriefSendRequest & { requestDigest: string }, signal: AbortSignal) {
    const reaction = request.reaction;
    if (!reaction) return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    let chat: { jid: string; name: string } | null;
    let targetKey: string;
    const wanted = withoutSelector(reaction.emoji);
    const own = (raw: WhatsappMessageRaw | undefined) =>
      withoutSelector(raw?.reactions.find((r) => r.from === 'me')?.emoji ?? '');
    const rowOf = (read: WhatsappMessageRaw[]) => read.find((r) => parseDataId(r.dataId)?.id === reaction.messageId);
    const acknowledged = (raw: WhatsappMessageRaw) =>
      outcome(request, 'acknowledged', {
        nativeId: `${reaction.messageId}:self`,
        envelope: {
          kind: 'reaction',
          accountJid: o.ownJid,
          chatJid: chat!.jid,
          nativeId: `${reaction.messageId}:self`,
          reaction: { targetMessageId: reaction.messageId, emoji: reaction.emoji },
          stored: true,
          seenAt: new Date(now()).toISOString(),
          present: own(raw) !== '',
        },
      });
    try {
      chat = await openTarget(request.targetJid ?? '');
      if (!chat) return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      const read = await rows(chat.jid, chat.name);
      const row = rowOf(read);
      const key = keyOf(read, reaction.messageId, chat.jid);
      if (
        !row ||
        !key ||
        (reaction.senderJid && bareJid(senderOf(read, key, chat.jid) ?? '') !== bareJid(reaction.senderJid))
      )
        return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      targetKey = key;
      if (own(row) === wanted) return acknowledged(row);
    } catch {
      return outcome(request, 'failed-before-dispatch', { reason: 'page-unavailable' });
    }
    if (signal.aborted) return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    let sent: DispatchResult;
    try {
      sent = await dispatch({
        kind: 'reaction',
        chatJid: pageJidOf(chat.jid),
        expectedNumber: bareJid(o.ownJid).split('@')[0]!,
        targetKey,
        emoji: reaction.emoji,
      });
    } catch {
      return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
    }
    if (sent.phase === 'before') return outcome(request, 'failed-before-dispatch', { reason: sent.reason });
    const deadline = Date.now() + confirmMs;
    for (;;) {
      if (signal.aborted) return outcome(request, 'uncertain', { reason: 'not-confirmed' });
      const row = rowOf(await rows(chat.jid, chat.name).catch(() => []));
      if (row && own(row) === wanted) return acknowledged(row);
      if (Date.now() > deadline) return outcome(request, 'uncertain', { reason: 'not-confirmed' });
      await delay(100);
    }
  }

  async function executeOperation(
    request: BriefSendRequest,
    opts: { signal?: AbortSignal } = {},
  ): Promise<WhatsappHelperOutcome> {
    const signal = opts.signal ?? o.signal;
    const digested = { ...request, requestDigest: request.requestDigest ?? digestBriefRequest(request) };
    // Brief does not create WhatsApp groups on this path (owner decision 2026-12-06): the page is not touched.
    if (request.kind === 'create-group')
      return outcome(digested, 'failed-before-dispatch', { reason: WHATSAPP_GROUP_CREATION_UNAVAILABLE });
    const kind = request.kind;
    const operation = kind === 'reaction' ? 'react' : kind === 'text' ? 'send-text' : 'send-file';
    return wa.run(operation, async () => {
      if (bareJid(request.accountJid) !== bareJid(o.ownJid))
        return outcome(digested, 'failed-before-dispatch', { reason: 'account-mismatch' });
      const existing = ledger.get(request.operationId);
      if (existing && existing.requestDigest === digested.requestDigest) return existing;
      if (existing || o.dispatchFor?.(request.operationId))
        return { operationId: request.operationId, requestDigest: digested.requestDigest, state: 'uncertain' as const };
      if (kind === 'text') return sendText(digested, signal);
      if (kind === 'reaction') return react(digested, signal);
      return sendFile(digested, signal);
    });
  }

  /**
   * A status read: the page is read, nothing is sent. A write of this worker answers from the ledger. Otherwise the
   * operation's request from Brief's journal is looked for in the chat: exactly 1 matching acknowledged own message
   * (or the own reaction) confirms it; anything else stays uncertain.
   */
  async function operationStatus(
    lookup: WhatsappOperationLookup,
    opts: { signal?: AbortSignal } = {},
  ): Promise<WhatsappHelperOutcome> {
    const signal = opts.signal ?? o.signal;
    return wa.run('operation-status', async () => {
      const known = ledger.get(lookup.operationId);
      if (known && known.state !== 'uncertain') return known;
      const request = o.requestFor?.(lookup.operationId) ?? null;
      const digest =
        known?.requestDigest ?? (request ? (request.requestDigest ?? digestBriefRequest(request)) : '0'.repeat(64));
      const answer = { operationId: lookup.operationId, requestDigest: digest };
      if (!request || !request.targetJid) return { ...answer, state: 'uncertain' as const };
      try {
        const chat = await openTarget(request.targetJid);
        if (!chat) return { ...answer, state: 'uncertain' as const };
        const read = await rows(chat.jid, chat.name);
        if (request.kind === 'reaction' && request.reaction) {
          const row = read.find((r) => parseDataId(r.dataId)?.id === request.reaction!.messageId);
          const own = withoutSelector(row?.reactions.find((r) => r.from === 'me')?.emoji ?? '');
          if (!row || own !== withoutSelector(request.reaction.emoji))
            return { ...answer, state: 'uncertain' as const };
          return {
            ...answer,
            state: 'acknowledged' as const,
            nativeId: `${request.reaction.messageId}:self`,
            envelope: {
              kind: 'reaction',
              accountJid: o.ownJid,
              chatJid: chat.jid,
              nativeId: `${request.reaction.messageId}:self`,
              reaction: { targetMessageId: request.reaction.messageId, emoji: request.reaction.emoji },
              stored: true,
            },
          };
        }
        if (request.kind !== 'text' && request.kind !== 'file') return { ...answer, state: 'uncertain' as const };
        // As strict as the write's own `before` set: only a message that the dispatch did not see, and that is not
        // older than the dispatch, can be this send. Without the dispatch evidence nothing is proof.
        const evidence = o.dispatchFor?.(lookup.operationId) ?? null;
        if (!evidence || evidence.chatJid !== chat.jid) return { ...answer, state: 'uncertain' as const };
        const seenBefore = new Set(evidence.before);
        const matches = read.filter((raw) => {
          const id = parseDataId(raw.dataId);
          const at = timeOf(raw);
          return (
            !!id &&
            id.fromMe &&
            !raw.pending &&
            !seenBefore.has(id.id) &&
            (!evidence.providerKey || raw.dataId === evidence.providerKey) &&
            (request.kind === 'file' ? !!evidence.providerKey && !!request.file && !!raw.media : !raw.media) &&
            raw.quoted === (request.quote?.messageId ?? null) &&
            at !== null &&
            at * 1000 >= evidence.dispatchedAt - DISPATCH_CLOCK_SLACK_MS &&
            (raw.text ?? '') === (request.text ?? '')
          );
        });
        const only = matches.length === 1 ? matches[0]! : null;
        const ts = only ? timeOf(only) : null;
        if (!only || ts === null || signal.aborted) return { ...answer, state: 'uncertain' as const };
        const id = parseDataId(only.dataId)!.id;
        return {
          ...answer,
          state: 'acknowledged' as const,
          nativeId: id,
          envelope: (request.kind === 'file' ? fileEnvelope : textEnvelope)(
            { ...request, requestDigest: digest },
            id,
            ts,
            o.ownJid,
          ),
        };
      } catch {
        return { ...answer, state: 'uncertain' as const };
      }
    });
  }

  async function status(): Promise<{ authenticated: boolean; linkedJid?: string }> {
    try {
      await wa.run('operation-status', () => wa.ensureApp());
      return { authenticated: true, linkedJid: o.ownJid };
    } catch {
      return { authenticated: false };
    }
  }

  /**
   * Whether a number is on WhatsApp, read from the chat list (fixture design): a number with a direct chat is
   * verified. Task 15.x confirms how WhatsApp Web shows a number without a chat.
   */
  async function verifyRecipients(request: WhatsappRecipientCheckInput): Promise<WhatsappRecipientCheckResult> {
    return wa.run('verify-recipient', async () => {
      await wa.ensureApp();
      const jid = `${request.phone}@c.us`;
      const found =
        /^\d{6,16}$/.test(request.phone) && bareJid(request.accountJid) === bareJid(o.ownJid)
          ? await verifiedNumber(jid)
          : false;
      return {
        protocolVersion: 1,
        accountJid: request.accountJid,
        storeBinding: request.storeBinding,
        phone: request.phone,
        verified: found,
        ...(found ? { targetJid: recordJid(jid), phoneJid: recordJid(jid) } : {}),
      };
    });
  }

  /** A staged file is checked before the one WA-JS upload. */
  async function sendFile(request: BriefSendRequest & { requestDigest: string }, signal: AbortSignal) {
    const file = request.file;
    if (!file) return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    let chat: { jid: string; name: string } | null;
    let before: Set<string>;
    let quoteKey: string | null = null;
    let bytes: Buffer;
    const mentions = mentionsOf(request);
    if (!mentions) return outcome(request, 'failed-before-dispatch', { reason: 'mention-unavailable' });
    try {
      const info = await stat(file.path, { bigint: true });
      if (
        !info.isFile() ||
        file.size > WHATSAPP_MAX_FILE_BYTES ||
        info.size !== BigInt(file.size) ||
        !nodeIdMatches(info.dev, file.expectedDevice) ||
        !nodeIdMatches(info.ino, file.expectedInode)
      )
        return outcome(request, 'failed-before-dispatch', { reason: 'file-changed' });
      bytes = await readFile(file.path);
      if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
        return outcome(request, 'failed-before-dispatch', { reason: 'file-changed' });
      chat = await openTarget(request.targetJid ?? '');
      if (!chat) return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      const read = await rows(chat.jid, chat.name);
      before = new Set(read.flatMap((r) => parseDataId(r.dataId)?.id ?? []));
      if (request.quote) {
        quoteKey = keyOf(read, request.quote.messageId, chat.jid);
        if (
          !quoteKey ||
          bareJid(request.quote.chatJid) !== bareJid(request.targetJid ?? '') ||
          bareJid(senderOf(read, quoteKey, chat.jid) ?? '') !== bareJid(request.quote.senderJid)
        )
          return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      }
    } catch {
      return outcome(request, 'failed-before-dispatch', { reason: 'page-unavailable' });
    }
    if (signal.aborted) return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    let providerKey: string;
    try {
      const key = await reserve(request.operationId, chat.jid, before);
      if (!key) return outcome(request, 'failed-before-dispatch', { reason: 'account-mismatch' });
      providerKey = key;
      if (signal.aborted) return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    } catch {
      return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    }
    let sent: DispatchResult;
    try {
      sent = await dispatch({
        kind: 'file',
        chatJid: pageJidOf(chat.jid),
        expectedNumber: bareJid(o.ownJid).split('@')[0]!,
        providerKey,
        text: request.text ?? '',
        quoteKey,
        mentions,
        bytes: bytes.toString('base64'),
        filename: file.name,
        mime: file.mime,
        presentation: file.presentation,
      });
    } catch {
      return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
    }
    if (sent.phase === 'before') return outcome(request, 'failed-before-dispatch', { reason: sent.reason });
    if (sent.id !== providerKey) return outcome(request, 'uncertain', { reason: 'not-confirmed' });
    const caption = request.text ?? '';
    const confirmed = await confirmNew(
      chat,
      before,
      (raw) => (raw.text ?? '') === caption && raw.media !== null && raw.dataId === sent.id,
      signal,
    );
    if (confirmed)
      return outcome(request, 'acknowledged', {
        nativeId: confirmed.id,
        envelope: fileEnvelope(request, confirmed.id, confirmed.ts, o.ownJid),
      });
    const partial = caption
      ? await confirmNew(chat, before, (raw) => (raw.text ?? '') === caption && raw.media === null, signal)
      : null;
    return outcome(request, 'uncertain', { reason: partial ? 'partial' : 'not-confirmed' });
  }

  const refresh = (chatJid: string): Promise<boolean> =>
    wa.run('operation-status', async () => {
      try {
        const chat = await openTarget(chatJid);
        if (!chat) return false;
        await rows(chat.jid, chat.name);
        return true;
      } catch {
        return false;
      }
    });

  return { executeOperation, operationStatus, status, verifyRecipients, held, refresh };
}

/** The acknowledged text message in the form the send worker verifies and publishes. */
function textEnvelope(
  request: BriefSendRequest & { requestDigest: string },
  nativeId: string,
  ts: number,
  ownJid: string,
): Record<string, unknown> {
  const text = request.text ?? '';
  const context = {
    ...(request.quote ? { stanzaId: request.quote.messageId, participant: request.quote.senderJid } : {}),
    ...(request.mentions?.length ? { mentionedJid: request.mentions } : {}),
  };
  return {
    kind: 'text',
    accountJid: request.accountJid,
    nativeId,
    chatJid: request.targetJid,
    senderJid: ownJid,
    serverTimestamp: new Date(ts * 1000).toISOString(),
    wireMessage: Object.keys(context).length
      ? { extendedTextMessage: { text, contextInfo: context } }
      : { conversation: text },
  };
}

function fileEnvelope(
  request: BriefSendRequest & { requestDigest: string },
  nativeId: string,
  ts: number,
  ownJid: string,
): Record<string, unknown> {
  const file = request.file!;
  const presentation = file.presentation;
  return {
    kind: presentation,
    accountJid: request.accountJid,
    nativeId,
    chatJid: request.targetJid,
    senderJid: ownJid,
    serverTimestamp: new Date(ts * 1000).toISOString(),
    wireMessage: {
      [`${presentation}Message`]: {
        fileName: file.name,
        mimetype: file.mime,
        fileLength: file.size,
        ...(request.text ? { caption: request.text } : {}),
        ...(request.quote ? { contextInfo: { stanzaId: request.quote.messageId } } : {}),
      },
    },
  };
}
