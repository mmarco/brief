/**
 * The WhatsApp composer path in the account's WhatsApp Web page (add-browser-session-sources D1, D6, tasks 9.5 and
 * 9.6). It is the `WhatsappHelperPort` and the reaction port of the send and reaction workers. The durable send
 * attempts, authorizations, Undo and the "uncertain never retries" rule apply.
 *
 * Each write is one dispatch, as Slack's `postOnce`:
 *
 *   read back the conversation ──▶ fill the provider's own form ──▶ read the form back ──▶ 1 click on Send
 *     (target chat, quote,          (text, mentions, quote,         (a mismatch clears the
 *      reaction target)              file)                            form: not sent)
 *   ──▶ confirm from the rendered chat: the new own message, acknowledged (no clock), or the own reaction
 *
 * A failure before the click is `failed-before-dispatch`: nothing was sent. A click that throws, or no confirmation,
 * is `uncertain`: the port never clicks again, and the worker never repeats it. A status read only reads the page; it
 * never dispatches. Only `WHATSAPP_WRITE_OPERATIONS` run here; acquisition operations are refused.
 *
 * Brief does not create WhatsApp groups on this path (owner decision 2026-12-06). A group creation request gets
 * `failed-before-dispatch` with the reason `WHATSAPP_GROUP_CREATION_UNAVAILABLE`, and the page is not touched.
 */
import { stat } from 'node:fs/promises';
import { nodeIdMatches } from '../../../shared/node/fileNodeId';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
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
   * Records the dispatch evidence of a text send durably, immediately before the one click. A throw stops the send
   * before dispatch: without the evidence, a later status read could not tell this send from an older one.
   */
  recordDispatch?(operationId: string, evidence: WhatsappDispatchEvidence): void;
  /** The dispatch evidence that a write recorded for the operation (also in an earlier worker life); null without it. */
  dispatchFor?(operationId: string): WhatsappDispatchEvidence | null;
  /** How long a write waits for WhatsApp's confirmation in the chat. Default 30 s. */
  confirmTimeoutMs?: number;
}

/**
 * What a text send knew at its dispatch: the chat, the ids of the messages it showed before the click, and the
 * dispatch time. A status read counts only a message that is not in `before` and is not older than `dispatchedAt`.
 */
export interface WhatsappDispatchEvidence {
  chatJid: string;
  before: string[];
  dispatchedAt: number;
}

/** The time labels of the real page have minute precision, and the provider's clock is not Brief's clock. */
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

const normalize = (text: string): string => text.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const withoutSelector = (emoji: string): string => emoji.replace(/️/g, '');
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const MENTION = /@(\d{5,20})/g;

/** The results of this worker's writes, by operation: a status read in the same worker life answers from here. */
const ledger = new Map<string, WhatsappHelperOutcome>();

export function createWhatsappBrowserPort(page: Page, o: WhatsappBrowserPortOptions): WhatsappBrowserPort {
  const wa = createWhatsappPage(page, o, 'composer');
  const timeout = o.loadTimeoutMs ?? 30_000;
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
  async function openTarget(targetJid: string): Promise<{ jid: string; name: string } | null> {
    await wa.ensureApp();
    const list = await wa.readChatList();
    const read = await wa.readLidPhones();
    if (read.size > 0) phones = read;
    let chat: (typeof list)[number] | undefined;
    if (bareJid(targetJid) === bareJid(o.ownJid)) {
      const own = await ownChatJid();
      const selfRows = list.filter((c) => c.self);
      chat = own !== null && selfRows.length === 1 && selfRows[0]!.pageJid === own ? selfRows[0] : undefined;
    } else chat = list.find((c) => c.pageJid === pageJidOf(targetJid) && c.kind !== 'skip');
    if (!chat) return null;
    await wa.openChat(chat.jid, chat.name);
    return { jid: chat.jid, name: chat.name };
  }

  /** The buttons of `scope` whose icon (the SVG title) is `icon`: the real page's controls have no other stable name. */
  const byIcon = (scope: string, icon: string) =>
    page.locator(scope).filter({ has: page.locator(WHATSAPP_WEB.iconTitle, { hasText: new RegExp(`^${icon}$`) }) });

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
              sender_jid: r.from === 'me' ? null : `${r.from}@s.whatsapp.net`,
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

  /** Whether the footer shows the quoted-reply bar. */
  const quoteShown = async (): Promise<boolean> =>
    (await page
      .locator(WHATSAPP_WEB.composeQuote)
      .count()
      .catch(() => 0)) > 0;

  /**
   * Clears the composer after a refusal before dispatch: nothing typed or quoted stays to be sent by hand. The real
   * text box is a Lexical editor, so the text is removed as a user does: select all, then delete. Escape closes the
   * quoted-reply bar (real).
   */
  async function clearComposer(): Promise<void> {
    try {
      if (await quoteShown()) {
        await page.keyboard.press('Escape');
        await delay(200);
      }
      const box = page.locator(WHATSAPP_WEB.composeBox);
      if ((await box.count()) !== 1) return;
      if (((await box.innerText({ timeout })) ?? '').trim() === '') return;
      await box.click({ timeout });
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.press('Backspace');
    } catch {
      // The page went away: nothing stays to be sent from it.
    }
  }

  /** A file preview that a refusal leaves: the page is loaded again, so nothing stays to be sent by hand. */
  async function dropPreview(): Promise<void> {
    if (
      (await page
        .locator(WHATSAPP_WEB.mediaCaption)
        .count()
        .catch(() => 0)) === 0
    )
      return;
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
  }

  /**
   * What the composer holds now: its text, its mentions and the quoted message (the React property `msg` of the
   * quoted-reply bar, real).
   */
  async function composer(box: string = WHATSAPP_WEB.composeBox): Promise<{
    text: string;
    mentions: string[];
    quoted: string | null;
  }> {
    return page.evaluate(
      (s) => {
        // The page's elements and React's objects have no types here: they are read with care.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- page objects, checked below
        type Any = any;
        const d = (globalThis as Any).document;
        const field = d.querySelector(s.box);
        const bar = d.querySelector(s.quote);
        let quoted: string | null = null;
        if (bar) {
          const key = Object.keys(bar).find((k) => k.startsWith(s.fiber));
          let fiber = key ? bar[key] : null;
          for (let i = 0; fiber && i < 6 && quoted === null; i++, fiber = fiber.return) {
            const id = fiber.memoizedProps?.msg?.id?.id;
            if (typeof id === 'string') quoted = id;
          }
        }
        return {
          text: (field?.innerText as string | undefined) ?? '',
          mentions: field
            ? Array.from(field.querySelectorAll('[data-mention-jid]') as ArrayLike<Any>).map(
                (m) => (m.getAttribute('data-mention-jid') as string | null) ?? '',
              )
            : [],
          quoted,
        };
      },
      { box, quote: WHATSAPP_WEB.composeQuote, fiber: WHATSAPP_WEB.reactFiberPrefix },
    );
  }

  /**
   * Opens a message's menu (real): the pointer goes over the message's row, which then shows its menu control. False
   * when the page does not show exactly 1 such message and control.
   */
  async function openMessageMenu(msgId: string): Promise<boolean> {
    if (!/^[A-Za-z0-9]{4,128}$/.test(msgId)) return false;
    const row = page
      .locator(`${WHATSAPP_WEB.messageList} [role="row"]`)
      .filter({ has: page.locator(`[data-id="${msgId}"]`) });
    if ((await row.count().catch(() => 0)) !== 1) return false;
    // A pointer that is over the row already shows no new hover: it moves away first.
    await page
      .locator('#main footer')
      .hover({ timeout })
      .catch(() => undefined);
    const menu = row.locator(WHATSAPP_WEB.messageMenu);
    // The real page shows the control some time after the pointer arrives, and a chat that is still rendering moves
    // the row: the pointer goes over the row again until the control shows.
    const deadline = Date.now() + Math.min(timeout, 5_000);
    for (;;) {
      await row.hover({ timeout });
      await delay(300);
      if ((await menu.count().catch(() => 0)) === 1) break;
      if (Date.now() > deadline) return false;
    }
    await menu.click({ timeout });
    return true;
  }

  /** Chooses Reply in a message's menu: the footer then shows the quoted-reply bar. */
  async function chooseReply(msgId: string): Promise<boolean> {
    if (!(await openMessageMenu(msgId))) return false;
    const reply = byIcon(WHATSAPP_WEB.menuItem, WHATSAPP_WEB.replyIcon);
    await reply
      .first()
      .waitFor({ timeout: Math.min(timeout, 5_000) })
      .catch(() => undefined);
    if ((await reply.count().catch(() => 0)) !== 1) {
      await page.keyboard.press('Escape').catch(() => undefined);
      return false;
    }
    await reply.click({ timeout });
    return true;
  }

  /** Types the text in `box`, with each mention chosen from WhatsApp's own mention list. */
  async function type(
    text: string,
    mentions: readonly string[],
    box: string = WHATSAPP_WEB.composeBox,
  ): Promise<boolean> {
    await page.locator(box).click({ timeout });
    const wanted = new Set(mentions.map(pageJidOf));
    let at = 0;
    for (const m of text.matchAll(MENTION)) {
      const jid = `${m[1]}@c.us`;
      if (!wanted.has(jid)) continue;
      if (m.index! > at) await page.keyboard.insertText(text.slice(at, m.index));
      await page.keyboard.insertText(`@${m[1]}`);
      const pick = page.locator(`${WHATSAPP_WEB.mentionItem}[data-jid="${jid}"]`);
      try {
        await pick.click({ timeout });
      } catch {
        return false;
      }
      at = m.index! + m[0].length;
    }
    if (at < text.length) await page.keyboard.insertText(text.slice(at));
    return true;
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
    const text = request.text ?? '';
    const target = request.targetJid ?? '';
    let chat: { jid: string; name: string } | null;
    let before: Set<string>;
    try {
      chat = await openTarget(target);
      if (!chat) return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      before = new Set((await rows(chat.jid, chat.name)).flatMap((r) => parseDataId(r.dataId)?.id ?? []));
      await clearComposer();
      if (request.quote && !(await chooseReply(request.quote.messageId)))
        return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      if (!(await type(text, request.mentions ?? []))) {
        await clearComposer();
        return outcome(request, 'failed-before-dispatch', { reason: 'mention-unavailable' });
      }
      // The form read back: the exact text, the exact mentions, the quoted message and 1 Send control, or nothing is
      // sent. The real page shows Send only while the box holds text.
      const form = await composer();
      const mentions = (request.mentions ?? []).map(pageJidOf).sort();
      if (
        normalize(form.text) !== normalize(text) ||
        form.mentions.slice().sort().join(',') !== mentions.join(',') ||
        form.quoted !== (request.quote?.messageId ?? null) ||
        (await byIcon(WHATSAPP_WEB.footerButton, WHATSAPP_WEB.sendIcon).count()) !== 1
      ) {
        await clearComposer();
        return outcome(request, 'failed-before-dispatch', { reason: 'form-mismatch' });
      }
    } catch (error) {
      await clearComposer();
      if (error instanceof BrowserSignInNeededError || error instanceof BrowserNeedsUpdateError || signal.aborted)
        return outcome(request, 'failed-before-dispatch', { reason: 'page-unavailable' });
      return outcome(request, 'failed-before-dispatch', { reason: 'page-unavailable' });
    }
    if (signal.aborted) {
      await clearComposer();
      return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    }
    // The dispatch evidence goes to the journal before the click: a status read after a restart needs it.
    try {
      o.recordDispatch?.(request.operationId, { chatJid: chat.jid, before: [...before], dispatchedAt: now() });
    } catch {
      await clearComposer();
      return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    }
    // The one dispatch. From here on nothing is clicked again.
    try {
      await byIcon(WHATSAPP_WEB.footerButton, WHATSAPP_WEB.sendIcon).click({ timeout, noWaitAfter: true });
    } catch {
      return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
    }
    const sent = await confirmNew(
      chat,
      before,
      (raw) =>
        normalize(raw.text ?? '') === normalize(text) &&
        raw.media === null &&
        raw.quoted === (request.quote?.messageId ?? null),
      signal,
    );
    if (!sent) return outcome(request, 'uncertain', { reason: 'not-confirmed' });
    return outcome(request, 'acknowledged', {
      nativeId: sent.id,
      envelope: textEnvelope(request, sent.id, sent.ts, o.ownJid),
    });
  }

  async function react(request: BriefSendRequest & { requestDigest: string }, signal: AbortSignal) {
    const target = request.targetJid ?? '';
    const reaction = request.reaction;
    if (!reaction) return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    const wanted = withoutSelector(reaction.emoji);
    let chat: { jid: string; name: string } | null;
    const own = (raw: WhatsappMessageRaw | undefined): string =>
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
      chat = await openTarget(target);
      if (!chat) return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      const row = rowOf(await rows(chat.jid, chat.name));
      if (!row || row.deleted || row.skipped)
        return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      // The page shows the requested result already: nothing to send.
      if (own(row) === wanted) return acknowledged(row);
      const tap = wanted === '' ? own(row) : wanted;
      if (!(await openMessageMenu(reaction.messageId)))
        return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
      // The menu's quick reactions (real): the emoji is an image's `alt`; `aria-pressed` marks the user's own one.
      await page
        .locator(WHATSAPP_WEB.quickReaction)
        .first()
        .waitFor({ timeout: Math.min(timeout, 5_000) })
        .catch(() => undefined);
      const buttons = await page.locator(WHATSAPP_WEB.quickReaction).evaluateAll((els) =>
        els.map((e) => {
          const el = e as unknown as {
            getAttribute(n: string): string | null;
            querySelector(q: string): { getAttribute(n: string): string | null } | null;
            textContent: string | null;
          };
          return {
            emoji: el.querySelector('img')?.getAttribute('alt') ?? el.textContent ?? '',
            pressed: el.getAttribute('aria-pressed') === 'true',
          };
        }),
      );
      const index = buttons.findIndex((b) => withoutSelector(b.emoji) === tap);
      // The read-back: a removal taps the pressed own emoji; an addition taps an emoji that is not pressed.
      if (index < 0 || buttons[index]!.pressed !== (wanted === '')) {
        await page.keyboard.press('Escape').catch(() => undefined);
        return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
      }
      if (signal.aborted) return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
      // The one dispatch.
      try {
        await page.locator(WHATSAPP_WEB.quickReaction).nth(index).click({ timeout, noWaitAfter: true });
      } catch {
        return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
      }
    } catch {
      return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    }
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
        if (request.kind !== 'text') return { ...answer, state: 'uncertain' as const };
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
            at !== null &&
            at * 1000 >= evidence.dispatchedAt - DISPATCH_CLOCK_SLACK_MS &&
            normalize(raw.text ?? '') === normalize(request.text ?? '')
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
          envelope: textEnvelope({ ...request, requestDigest: digest }, id, ts, o.ownJid),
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
      const found = (await wa.readChatList()).some((c) => c.pageJid === jid && c.kind === 'dm');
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

  /** File send (task 9.6). */
  async function sendFile(request: BriefSendRequest & { requestDigest: string }, signal: AbortSignal) {
    const file = request.file;
    const target = request.targetJid ?? '';
    if (!file) return outcome(request, 'failed-before-dispatch', { reason: 'not-dispatched' });
    let chat: { jid: string; name: string } | null;
    let before: Set<string>;
    try {
      // The staged file must still be the one the attempt froze.
      const info = await stat(file.path, { bigint: true });
      if (
        !info.isFile() ||
        info.size !== BigInt(file.size) ||
        !nodeIdMatches(info.dev, file.expectedDevice) ||
        !nodeIdMatches(info.ino, file.expectedInode)
      )
        return outcome(request, 'failed-before-dispatch', { reason: 'file-changed' });
      chat = await openTarget(target);
      if (!chat) return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      before = new Set((await rows(chat.jid, chat.name)).flatMap((r) => parseDataId(r.dataId)?.id ?? []));
      await clearComposer();
      if (request.quote && !(await chooseReply(request.quote.messageId)))
        return outcome(request, 'failed-before-dispatch', { reason: 'target-unavailable' });
      // The real page (2026-12-06): Attach, then Document, opens the browser's file chooser; the chosen file opens a
      // preview with its own caption box and Send control.
      await byIcon(WHATSAPP_WEB.footerButton, WHATSAPP_WEB.attachIcon).click({ timeout });
      const chooser = page.waitForEvent('filechooser', { timeout });
      await byIcon(WHATSAPP_WEB.menuItem, WHATSAPP_WEB.documentIcon).click({ timeout });
      await (await chooser).setFiles(file.path, { timeout });
      await page.locator(WHATSAPP_WEB.mediaCaption).waitFor({ timeout });
      const caption = request.text ?? '';
      if (caption && !(await type(caption, request.mentions ?? [], WHATSAPP_WEB.mediaCaption))) {
        await dropPreview();
        return outcome(request, 'failed-before-dispatch', { reason: 'mention-unavailable' });
      }
      // The preview read back: exactly 1 file, the staged file's name, the caption, the quote and 1 Send control.
      const form = await composer(WHATSAPP_WEB.mediaCaption);
      const name = file.path.split(/[\\/]/).pop() ?? '';
      const thumbs = await page
        .locator(WHATSAPP_WEB.mediaThumb)
        .evaluateAll((els) =>
          els.map((e) => (e as unknown as { getAttribute(n: string): string | null }).getAttribute('aria-label') ?? ''),
        );
      if (
        thumbs.length !== 1 ||
        !thumbs[0]!.includes(name) ||
        normalize(form.text) !== normalize(caption) ||
        form.quoted !== (request.quote?.messageId ?? null) ||
        (await byIcon(WHATSAPP_WEB.mediaSend, WHATSAPP_WEB.sendIcon).count()) !== 1
      ) {
        await dropPreview();
        return outcome(request, 'failed-before-dispatch', { reason: 'form-mismatch' });
      }
    } catch {
      await dropPreview();
      await clearComposer();
      return outcome(request, 'failed-before-dispatch', { reason: 'page-unavailable' });
    }
    if (signal.aborted) {
      await dropPreview();
      return outcome(request, 'failed-before-dispatch', { reason: 'cancelled' });
    }
    try {
      await byIcon(WHATSAPP_WEB.mediaSend, WHATSAPP_WEB.sendIcon).click({ timeout, noWaitAfter: true });
    } catch {
      return outcome(request, 'uncertain', { reason: 'dispatch-unconfirmed' });
    }
    const caption = normalize(request.text ?? '');
    const sent = await confirmNew(
      chat,
      before,
      (raw) => normalize(raw.text ?? '') === caption && raw.media !== null,
      signal,
    );
    if (sent)
      return outcome(request, 'acknowledged', {
        nativeId: sent.id,
        envelope: fileEnvelope(request, sent.id, sent.ts, o.ownJid),
      });
    // The caption arrived without the file: a partial outcome, never repeated.
    const partial = caption
      ? await confirmNew(chat, before, (raw) => normalize(raw.text ?? '') === caption && raw.media === null, signal)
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
