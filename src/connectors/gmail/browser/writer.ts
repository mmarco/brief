/**
 * Gmail compose writes through the account's signed-in Gmail page (add-browser-session-sources D1, D6, D15).
 *
 * Every change goes through Gmail's own compose form (`composeForm.ts`), as the real web app showed it on 2026-12-06:
 *
 * - Draft create, reply, forward and update type into the form, and the web app saves the draft itself. The saved
 *   draft is then read back from Gmail (the detail call of its thread and its raw message) and must carry exactly the
 *   chosen recipients, subject and files.
 * - Delete uses the form's own Discard control.
 * - Reply, forward and every write of a reply draft need Gmail's thread view, which marks the thread's unread mail as
 *   read. The owner accepted that on 2026-12-08: the write is the user's own action in that thread. An import never
 *   opens the thread view.
 * - A send opens the saved draft in its form, reads the recipients back from the form and compares them with the
 *   draft, then uses the form's Send control once (`runWriteStep`). The Sent folder confirms it. A mismatch, an extra
 *   or uncommitted recipient, a disabled Send control, a lost session or a changed page stops before dispatch
 *   (`GmailWriteNotStartedError`). No confirmation in time is `GmailSendOutcomeUnknownError`, and nothing is sent
 *   again.
 * - Brief's own requests are reads only, checked against `GMAIL_WRITE_CALLS` before they start: the app page, the
 *   list and detail calls and the raw message. Brief makes no state-changing request of its own.
 *
 * A draft id is `<draft>_<thread>`: the draft's sync id `msg-a:r<decimal>` without `msg-a:`, and its thread's sync id
 * without `thread-` and `:` (`r-123_ar-456` for a new message, `r-123_f789` for a reply). Both stay the same through
 * every save. The message's hex id changes with each save.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { Page } from '../../../shared/node/browser-session/attach';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer, PACING } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { runWriteStep, toProviderOutcome } from '../../../shared/node/browser-session/writeStep';
import { SourceContractError } from '../../../source/contract';
import {
  GmailSendOutcomeUnknownError,
  GmailWriteNotStartedError,
  type GmailDraft,
  type GmailDraftFields,
  type GmailDraftRef,
  type GmailDraftWriter,
  type GmailSentMessageRead,
} from '../draft-writer';
import { GmailApiError, GmailRateLimitError } from '../errors';
import { draftOf } from './draftResource';
import { GmailSourceAbsentError } from '../source-client';
import { createGmailAppSession, type GmailAppSession } from './app';
import {
  closeForm,
  fillForm,
  openAnswerForm,
  openDraftForm,
  openNewForm,
  pressControl,
  readFormState,
  shownAddresses,
  watchDraftSaves,
  type GmailForm,
} from './composeForm';
import { parseRawGmailMessage } from './rawMessage';
import { gmailLabelIds, hexOfSyncId, parseSyncListPage } from './shapes';

/** One kind of request that the compose path may make. */
export interface GmailWriteCall {
  name: string;
  method: 'GET' | 'POST';
  path: RegExp;
  query?(query: URLSearchParams): boolean;
}

/** The only calls the Gmail browser writer makes itself: reads. The compose form makes every change. */
export const GMAIL_WRITE_CALLS: readonly GmailWriteCall[] = Object.freeze([
  {
    name: 'gmail.app',
    method: 'GET',
    path: /^\/mail\/u\/(\d+\/)?$/,
    query: (q) => !q.has('view') && !q.has('act') && !q.has('th'),
  },
  // The raw message of a draft or of a sent message: headers, body and files.
  {
    name: 'gmail.raw',
    method: 'GET',
    path: /^\/mail\/u\/\d+\/$/,
    query: (q) => q.get('view') === 'att' && q.get('disp') === 'comp' && q.get('attid') === '0' && q.has('th'),
  },
  // The detail call of a draft's thread.
  { name: 'gmail.detail', method: 'POST', path: /^\/sync\/u\/\d+\/i\/fd$/ },
  // The Message-ID search that finds a thread and confirms a send.
  { name: 'gmail.list', method: 'POST', path: /^\/sync\/u\/\d+\/i\/bv$/ },
]);

/** Throws before any request that is not one of `GMAIL_WRITE_CALLS`. */
export function assertGmailWriteCall(method: string, pathWithQuery: string): void {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://gmail.invalid');
  } catch {
    throw new Error('gmail-call-not-allowed');
  }
  const allowed = GMAIL_WRITE_CALLS.some(
    (call) =>
      call.method === method.toUpperCase() &&
      call.path.test(url.pathname) &&
      (call.query ? call.query(url.searchParams) : true),
  );
  if (!allowed) throw new Error('gmail-call-not-allowed');
}

export interface GmailBrowserWriterOptions {
  origins: ProviderOriginSet;
  clock: Clock;
  /** How long the Sent folder may take to show a send. */
  confirmTimeoutMs: number;
  /** The account's address: the writer opens that account's mailbox. */
  account?: string;
  /** The account's browser state when a send starts. Default `connected`: main checks it before it gives the page. */
  sessionState?: () => BrowserAccountState;
  signal?: AbortSignal;
  /** How long to wait for the web app's first sync call, for the compose form and for a saved draft. Default 30 s. */
  observeTimeoutMs?: number;
}

/** The wait between 2 read requests of one account; each throttle answer doubles it. */
const WRITE_DELAY_MS = 250;
const CHECK_POLL_MS = 1_000;
/** The wait between 2 reads of a saved draft while Gmail saves it. Each read is 1 detail call (and 1 raw message). */
const SAVE_POLL_MS = 2_500;

const HEX_ID = /^[0-9a-f]{1,16}$/;
const DRAFT_ID = /^(r-?\d{1,24})_([a-z])(r?-?\d{1,24})$/;

/** The draft id of a draft's sync id and its thread's sync id. */
export function gmailDraftIdOf(draftSync: string, threadSync: string): string {
  const draft = /^msg-a:(r-?\d{1,24})$/.exec(draftSync)?.[1];
  const thread = /^thread-([a-z]):(r?-?\d{1,24})$/.exec(threadSync);
  if (!draft || !thread) throw new BrowserNeedsUpdateError('gmail.draft-id');
  return `${draft}_${thread[1]}${thread[2]}`;
}

/** The draft's sync id and its thread's sync id, or null for an id of another form. */
export function parseGmailDraftId(draftId: string): { draftSync: string; threadSync: string } | null {
  const m = DRAFT_ID.exec(draftId);
  return m ? { draftSync: `msg-a:${m[1]}`, threadSync: `thread-${m[2]}:${m[3]}` } : null;
}

/** The code of a failure before Gmail changed anything. */
function notStarted(error: unknown): GmailWriteNotStartedError | null {
  if (error instanceof GmailWriteNotStartedError) return error;
  if (error instanceof BrowserSignInNeededError) return new GmailWriteNotStartedError('reconnect-needed');
  if (error instanceof BrowserNeedsUpdateError)
    // The page control or call that changed stays on the error for a diagnosis.
    return Object.assign(new GmailWriteNotStartedError('browser-needs-update'), { where: error.where });
  if (error instanceof GmailRateLimitError) return new GmailWriteNotStartedError('rate-limited');
  return null;
}

/** Runs `run`; a failure before anything changed at Gmail becomes `GmailWriteNotStartedError`. */
async function beforeChange<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw notStarted(error) ?? error;
  }
}

/** The Message-ID of a raw message, as its header gives it. */
function messageIdHeaderOf(raw: Buffer): string | null {
  const end = raw.indexOf('\r\n\r\n');
  const head = raw.subarray(0, end < 0 ? Math.min(raw.length, 65_536) : end).toString('latin1');
  const value = /^Message-ID:[ \t]*(?:\r?\n[ \t]+)?(<?[^\s<>"]{1,900}>?)[ \t]*$/im.exec(head)?.[1];
  return value && /^<?[^\s()"<>]+@[^\s()"<>]+>?$/.test(value) ? value : null;
}

const at = (value: unknown, ...path: number[]): unknown =>
  path.reduce<unknown>((v, k) => (Array.isArray(v) ? v[k] : undefined), value);

const normal = (a: string): string => a.trim().toLowerCase();
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].map(normal).sort().join('\n') === [...b].map(normal).sort().join('\n');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createGmailBrowserWriter(page: Page, o: GmailBrowserWriterOptions): GmailDraftWriter {
  const signal = o.signal ?? new AbortController().signal;
  const waitMs = o.observeTimeoutMs ?? 30_000;
  const app: GmailAppSession = createGmailAppSession(page, {
    origins: o.origins,
    // Writes are rare and run under the account's page lease. A throttle answer doubles the wait from this delay.
    pacer: createPacer({ delayMs: WRITE_DELAY_MS, maxBackoffMs: PACING.google.maxBackoffMs, clock: o.clock }),
    signal,
    ...(o.account ? { account: o.account } : {}),
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    assertCall: (method, path) => assertGmailWriteCall(method, path),
    what: 'compose-write',
  });

  const raws = new Map<string, Buffer>();

  async function filesOf(paths: readonly string[]): Promise<string[]> {
    return Promise.all(paths.map(async (path) => `${basename(path)}:${(await readFile(path)).length}`));
  }

  /**
   * The raw message, or null when Gmail no longer returns it. Right after the form closes, the page can still be busy
   * and the download fails without a status: it is tried again after a pause, at most 3 times (2026-12-06).
   */
  async function rawOf(hex: string): Promise<Buffer | null> {
    // A hex id names 1 saved version of a message: its raw message never changes.
    const known = raws.get(hex);
    if (known) return known;
    for (let attempt = 1; ; attempt++) {
      try {
        const raw = await app.raw(hex);
        if (raws.size >= 20) raws.clear();
        raws.set(hex, raw);
        return raw;
      } catch (error) {
        if (error instanceof GmailSourceAbsentError) return null;
        if (!(error instanceof GmailApiError && error.status === 0) || attempt >= 3) throw error;
        await sleep(1_500);
      }
    }
  }

  /** The draft id of the draft whose current message is `messageId`, or undefined. */
  async function findDraft(messageId: string): Promise<string | undefined> {
    const facts = await messageFacts(messageId);
    if (!facts) return undefined;
    const detail = await app.threads([facts.threadSync]);
    const entry =
      Array.isArray(detail) && Array.isArray(detail[1])
        ? detail[1].find((t: unknown) => at(t, 0) === facts.threadSync)
        : undefined;
    const messages = at(entry, 1, 1);
    const message = Array.isArray(messages) ? messages.find((m: unknown) => at(m, 27) === messageId) : undefined;
    const sync = at(message, 0);
    return typeof sync === 'string' && /^msg-a:r-?\d{1,24}$/.test(sync)
      ? gmailDraftIdOf(sync, facts.threadSync)
      : undefined;
  }

  /** The draft as Gmail holds it now: the detail call of its thread gives its message, the raw message the rest. */
  async function readDraft(draftId: string): Promise<GmailDraft | 'gone'> {
    const ids = parseGmailDraftId(draftId);
    if (!ids) throw new BrowserNeedsUpdateError('gmail.draft-id');
    const detail = await app.threads([ids.threadSync]);
    if (!Array.isArray(detail)) throw new BrowserNeedsUpdateError('gmail.detail');
    const threads = detail[1];
    if (threads !== null && threads !== undefined && !Array.isArray(threads))
      throw new BrowserNeedsUpdateError('gmail.detail');
    const entry = (threads ?? []).find((t: unknown) => at(t, 0) === ids.threadSync);
    const messages = at(entry, 1, 1);
    const message = Array.isArray(messages) ? messages.find((m: unknown) => at(m, 0) === ids.draftSync) : undefined;
    if (!message) return 'gone';
    const labels = at(message, 3);
    const hex = at(message, 27);
    if (!Array.isArray(labels) || typeof hex !== 'string' || !HEX_ID.test(hex))
      throw new BrowserNeedsUpdateError('gmail.detail');
    // Only a draft: a sent message keeps the draft's sync id, without the draft label.
    if (!labels.includes('^r')) return 'gone';
    const threadHex =
      hexOfSyncId(ids.threadSync) ??
      (typeof at(entry, 1, 0, 16) === 'string' && HEX_ID.test(at(entry, 1, 0, 16) as string)
        ? (at(entry, 1, 0, 16) as string)
        : hex);
    const raw = await rawOf(hex);
    if (!raw) return 'gone';
    try {
      const resource = parseRawGmailMessage(raw, {
        id: hex,
        threadId: threadHex,
        labelIds: gmailLabelIds(labels.filter((l): l is string => typeof l === 'string')),
        internalDate: String(typeof at(message, 2) === 'number' ? at(message, 2) : 0),
      });
      const draft = draftOf({ id: draftId, message: resource });
      return { ...draft, draftId, messageId: hex, threadId: threadHex };
    } catch (error) {
      if (error instanceof SourceContractError) throw new BrowserNeedsUpdateError('gmail.raw');
      throw error;
    }
  }

  /** The thread sync id and Message-ID of a listed message, by its hex id. */
  async function messageFacts(
    hex: string,
  ): Promise<{ threadSync: string; messageIdHeader: string; labelIds: string[] } | null> {
    if (!HEX_ID.test(hex)) return null;
    const raw = await rawOf(hex);
    const header = raw ? messageIdHeaderOf(raw) : null;
    if (!header) return null;
    const list = parseSyncListPage(await app.search(`in:anywhere rfc822msgid:${header.replace(/^<|>$/g, '')}`, 0, 5));
    for (const thread of list.threads) {
      const found = thread.messages.find((m) => m.id === hex);
      if (found) return { threadSync: thread.syncId, messageIdHeader: header, labelIds: found.labelIds };
    }
    return null;
  }

  /**
   * One save through the compose form. Gmail may save the draft as soon as the form has content, so a failure after
   * the form opened is the caller's unknown outcome. The saved draft is then read back from Gmail and must carry
   * exactly the chosen recipients, subject and files.
   */
  async function save(
    open: () => Promise<{ form: GmailForm; threadSync: string | null; created: boolean }>,
    fields: GmailDraftFields,
    keepSubject: boolean,
  ): Promise<GmailDraftRef> {
    const files = fields.attachPaths === undefined ? undefined : await filesOf(fields.attachPaths);
    await beforeChange(() => app.open());
    // The page must show the account's own identity before the form opens: the form saves as soon as it has content.
    await beforeChange(() => app.assertAccount());
    const saves = watchDraftSaves(page);
    try {
      const { form, threadSync: known, created } = await beforeChange(open);
      const abandon = async () => {
        // A new draft that Brief made has no other owner: the form's own Discard removes it.
        if (created) await pressControl(page, form, 'discard').catch(() => false);
        else await closeForm(page, form).catch(() => undefined);
      };
      await fillForm(page, form, {
        to: fields.to,
        cc: fields.cc,
        bcc: fields.bcc,
        subject: keepSubject ? null : fields.subject,
        body: { html: fields.html, text: fields.text ?? fields.body },
        attachPaths: fields.attachPaths,
      }).catch(async (error: unknown) => {
        await abandon();
        throw error;
      });
      // The form shows exactly the chosen addresses, as chips or as typed text that the save takes.
      const state = await readFormState(page, form);
      if (
        !sameSet(shownAddresses(state, 'to'), fields.to) ||
        !sameSet(shownAddresses(state, 'cc'), fields.cc) ||
        !sameSet(shownAddresses(state, 'bcc'), fields.bcc)
      ) {
        await abandon();
        // The code holds counts only: chips and typed addresses of each field.
        const counts = (['to', 'cc', 'bcc'] as const)
          .map((f) => `${f}${state[f].length}t${shownAddresses(state, f).length - state[f].length}`)
          .join('-');
        throw Object.assign(new Error('gmail-draft-recipients-mismatch'), { code: `gmail-form-${counts}` });
      }
      await closeForm(page, form);
      const deadline = o.clock.now() + waitMs;
      for (;;) {
        signal.throwIfAborted();
        await saves.settled();
        const threadSync = known ?? saves.latest(form.draftSync)?.threadSync ?? null;
        if (threadSync) {
          const draftId = gmailDraftIdOf(form.draftSync, threadSync);
          const held = await readDraft(draftId).catch(() => 'gone' as const);
          if (
            held !== 'gone' &&
            sameSet(held.to, fields.to) &&
            sameSet(held.cc, fields.cc) &&
            sameSet(held.bcc, fields.bcc) &&
            (keepSubject || held.subject === fields.subject) &&
            (files === undefined ||
              sameSet(
                held.attachments.map((f) => `${f.filename}:${f.size}`),
                files,
              ))
          )
            return { draftId, messageId: held.messageId, threadId: held.threadId };
        }
        if (o.clock.now() >= deadline)
          throw Object.assign(new Error('gmail-draft-not-confirmed'), {
            code: threadSync ? 'gmail-draft-not-matching' : 'gmail-draft-no-save-answer',
          });
        await sleep(SAVE_POLL_MS);
      }
    } finally {
      saves.stop();
    }
  }

  /**
   * Opens a saved draft in its form. A click on the draft's row opens a reply draft in its thread view, which marks
   * the thread's unread mail as read. The owner accepted that on 2026-12-08: the write is the user's own action in
   * that thread.
   */
  async function openHeld(draftId: string, draft: GmailDraft): Promise<GmailForm> {
    const ids = parseGmailDraftId(draftId);
    if (!ids || !draft.messageIdHeader) throw new BrowserNeedsUpdateError('gmail.draft-id');
    return openDraftForm(page, { ...ids, messageIdHeader: draft.messageIdHeader }, waitMs, signal);
  }

  /** A reply or forward form of 1 message, in its thread. */
  async function answer(messageId: string, kind: 'reply' | 'forward', fields: GmailDraftFields) {
    return save(
      async () => {
        const facts = await messageFacts(messageId);
        if (!facts) throw new GmailWriteNotStartedError('gmail-message-gone');
        // The Reply and Forward controls are in the thread view, which marks the thread's unread mail as read
        // (accepted by the owner on 2026-12-08).
        const form = await openAnswerForm(
          page,
          { hex: messageId, threadSync: facts.threadSync, messageIdHeader: facts.messageIdHeader },
          kind,
          waitMs,
          signal,
        );
        return { form, threadSync: facts.threadSync, created: true };
      },
      fields,
      true,
    );
  }

  /** The Sent message of a sent draft, or null: a Message-ID search of Sent, then the draft's own thread. */
  async function sentOf(
    draft: GmailDraft,
    ids: { draftSync: string; threadSync: string },
  ): Promise<{ messageId: string; threadId: string } | null> {
    if (draft.messageIdHeader) {
      const list = parseSyncListPage(
        await app.search(`in:sent rfc822msgid:${draft.messageIdHeader.replace(/^<|>$/g, '')}`, 0, 5),
      );
      for (const thread of list.threads)
        for (const m of thread.messages)
          if (m.labelIds.includes('SENT') && !m.labelIds.includes('DRAFT'))
            return { messageId: m.id, threadId: m.threadId };
    }
    const detail = await app.threads([ids.threadSync]);
    const entry =
      Array.isArray(detail) && Array.isArray(detail[1])
        ? detail[1].find((t: unknown) => at(t, 0) === ids.threadSync)
        : undefined;
    const messages = at(entry, 1, 1);
    const sent = Array.isArray(messages) ? messages.find((m: unknown) => at(m, 0) === ids.draftSync) : undefined;
    const labels = at(sent, 3);
    const hex = at(sent, 27);
    if (
      Array.isArray(labels) &&
      labels.includes('^f') &&
      !labels.includes('^r') &&
      typeof hex === 'string' &&
      HEX_ID.test(hex)
    )
      return { messageId: hex, threadId: hexOfSyncId(ids.threadSync) ?? hex };
    return null;
  }

  return {
    async readSentMessage(messageId): Promise<GmailSentMessageRead | 'gone'> {
      const facts = await messageFacts(messageId);
      return facts ? { id: messageId, labelIds: facts.labelIds, messageIdHeader: facts.messageIdHeader } : 'gone';
    },
    replyDraft: (messageId, fields) => answer(messageId, 'reply', fields),
    // A forward carries the original's files; the caller replaces the draft with its own content after.
    forwardDraft: (messageId, fields) => {
      const { attachPaths: _kept, ...rest } = fields;
      return answer(messageId, 'forward', rest);
    },
    createDraft: (fields) =>
      save(
        async () => ({ form: await openNewForm(page, waitMs, signal), threadSync: null, created: true }),
        { ...fields, attachPaths: fields.attachPaths ?? [] },
        false,
      ),
    async updateDraft(draftId, fields) {
      const held = await beforeChange(() => readDraft(draftId));
      if (held === 'gone') throw new GmailWriteNotStartedError('draft-gone');
      const ids = parseGmailDraftId(draftId)!;
      // A reply or a forward keeps the subject that Gmail gave it: it opens as a card in its thread (a `thread-f:`
      // thread that Gmail held before the draft), and a card has no subject field.
      return save(
        async () => ({ form: await openHeld(draftId, held), threadSync: ids.threadSync, created: false }),
        fields,
        held.inReplyTo !== null || ids.threadSync.startsWith('thread-f:'),
      );
    },
    getDraft: (draftId) => beforeChange(() => readDraft(draftId)),
    // A draft id of the removed Gmail API path has no sync ids: the draft is found again by its message (task 17.13).
    async currentDraftId(draftId, messageId) {
      return parseGmailDraftId(draftId) ? draftId : findDraft(messageId);
    },
    findDraftByMessageId: (messageId) => findDraft(messageId),
    async deleteDraft(draftId) {
      const held = await beforeChange(() => readDraft(draftId));
      if (held === 'gone') return;
      const form = await beforeChange(() => openHeld(draftId, held));
      await beforeChange(() => app.assertAccount());
      if (!(await pressControl(page, form, 'discard'))) throw new GmailWriteNotStartedError('browser-needs-update');
      const deadline = o.clock.now() + waitMs;
      while ((await readDraft(draftId).catch(() => null)) !== 'gone') {
        if (o.clock.now() >= deadline) throw new Error('gmail-draft-delete-not-confirmed');
        await sleep(CHECK_POLL_MS);
      }
    },
    async sendDraft(draftId, attempt) {
      const draft = await beforeChange(() => readDraft(draftId));
      if (draft === 'gone') throw new GmailWriteNotStartedError('draft-gone');
      // The form is compared with the attempt's own recipients, not with what Gmail holds now (review 14.1, finding 7).
      // A draft that no longer carries them stops before the form opens.
      const expected = attempt
        ? { to: [...attempt.to], cc: [...attempt.cc], bcc: [...attempt.bcc] }
        : { to: draft.to, cc: draft.cc, bcc: draft.bcc };
      if (
        attempt &&
        (!sameSet(draft.to, expected.to) || !sameSet(draft.cc, expected.cc) || !sameSet(draft.bcc, expected.bcc))
      )
        throw new GmailWriteNotStartedError('browser-recipient-mismatch');
      const ids = parseGmailDraftId(draftId)!;
      if (!draft.messageIdHeader) throw new GmailWriteNotStartedError('browser-needs-update');
      // The Sent search is ready before the send: its first use loads the web app's own list call.
      await beforeChange(() => sentOf(draft, ids));
      let form: GmailForm | null = null;
      const sent: { value: { messageId: string; threadId: string } | null } = { value: null };
      const outcome = await runWriteStep(
        {
          sessionState: o.sessionState ?? (() => 'connected'),
          expected: { kind: 'recipients', ...expected },
          readBack: async () => {
            form = await openHeld(draftId, draft);
            const state = await readFormState(page, form);
            // The identity, read again in the same page lease, immediately before the Send press.
            await app.assertAccount();
            return {
              target: { kind: 'recipients', to: state.to, cc: state.cc, bcc: state.bcc },
              sendEnabled: state.sendEnabled === true,
              uncommitted: state.typed,
            };
          },
          dispatch: async () => {
            if (!form || !(await pressControl(page, form, 'send'))) throw new Error('gmail-send-control-gone');
          },
          confirm: async () => (sent.value = await sentOf(draft, ids)) !== null,
        },
        { confirmTimeoutMs: o.confirmTimeoutMs, clock: o.clock, signal },
      );
      if (outcome.kind === 'not-sent') {
        const result = toProviderOutcome(outcome);
        throw new GmailWriteNotStartedError(result.kind === 'not-sent' ? result.code : 'browser-not-sent');
      }
      if (outcome.kind === 'unknown' || !sent.value) throw new GmailSendOutcomeUnknownError();
      return sent.value;
    },
  };
}
