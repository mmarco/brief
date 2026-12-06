/**
 * Gmail compose in main (add-gmail-compose D3): the open composers, held in
 * memory only, and every Gmail draft write they make.
 *
 * Every write goes through the account's `GogGmailWriter` and starts from a
 * user action (open, save, send, Undo, Check again, Keep as new draft,
 * Discard, close); the only write Brief repeats on its own is a draft save
 * answered 429, at SAVE_RETRY_DELAYS_MS. A send is never repeated: an outcome
 * that is not known is settled by asking Gmail for the draft (gone means
 * sent).
 *
 *   • open writes nothing. The first save with a non-blank body creates the
 *     draft (`drafts reply` / `forward` / `create`); later saves update it.
 *     gog's reply only ADDS recipients to the sender it derives, so a reply
 *     whose recipients came out different gets one exact update.
 *   • saves are queued per composer: one in flight, the newest fields saved
 *     after it.
 *   • Send saves the composer's last changes, then waits UNDO_SEND_MS on a
 *     main-process timer before `drafts send <draftId>`. Close keeps that
 *     timer; abandon(), Discard and stop() clear it, so a quit leaves the
 *     draft unsent. Nothing is written once stop() has begun.
 *   • attachments live in `gmailComposeAttachments.ts`: the window gets ids,
 *     main keeps the paths, and a pick or removal is saved at once. A save
 *     passes paths only once the set changed; a forward's (or an edited
 *     draft's) own parts are then re-attached from Brief's verified copies.
 *   • before every writer call the account's generation must still be the one
 *     the composer opened with, else the write fails `account-removed`.
 *   • log lines carry a ComposeErrorCode and the error's origin only: never a
 *     recipient, subject, body, filename or gog's own text.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../db/index';
import { ownAddresses } from '../db/contacts/ownAddresses';
import {
  gmailComposeTarget,
  gmailForwardableAttachments,
  gmailForwardedAttachment,
  type GmailComposeTarget,
} from '../db/gmail/gmailComposeTargets';
import { googleAccountKeys, googleSourceAccounts } from '../db/google/googleAccounts';
import type { GmailDraft, GmailDraftFields, GogGmailWriter } from '../connectors/gmail/gog-writer';
import { toMarkdown } from '../shared/node/markdown';
import {
  COMPOSE_HOLD_IDLE_MS,
  COMPOSE_HOLD_LEASE_MS,
  COMPOSE_HOLD_RENEW_MS,
  COMPOSE_RESUME_WINDOW_MS,
  parseAddressList,
  SAVE_RETRY_DELAYS_MS,
  UNDO_SEND_MS,
  type ComposeAccount,
  type ComposeAttachment,
  type ComposeAttachmentPick,
  type ComposeErrorCode,
  type ComposeFields,
  type ComposeSession,
  type ComposeState,
  type ComposeStatus,
  type ComposeTarget,
} from '../shared/web/gmailCompose';
import { ComposeAttachments, type CopyOf } from './gmailComposeAttachments';
import { composeErrorCode, errorOrigin } from './sourceSyncErrors';
import { isGmailNotConfigured } from './sources/google/status';

export interface GmailComposeDeps {
  db: () => Db;
  /** R24: the account's credential holds gmail read and gmailCompose (R20). */
  canSend: (accountId: string) => boolean;
  /** null when the account's credential lacks gmail.compose. */
  writerFor: (accountId: string, signal: AbortSignal) => GogGmailWriter | null;
  accountAddress: (accountId: string) => string | undefined;
  /** undefined: the account is gone. */
  generation: (accountId: string) => number | undefined;
  requestCheck: (accountId: string) => void;
  /** Legacy standalone service status; it is no longer the window's neutral compose event. */
  send: (name: 'onComposeStatus', status: ComposeStatus) => void;
  pickFiles: () => Promise<string[]>;
  fileSize: (path: string) => number;
  /** Absolute path of Brief's verified copy, by stored attachment id. */
  attachmentCopyPath: (attachmentId: string) => Promise<string | undefined>;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /**
   * D10: hold the account's Gmail acquisition until `untilMs` (epoch ms), or lift it with 0, in main's own registry and
   * the backfill worker's (src/shared/node/gmailReadHold.ts).
   */
  holdReads: (accountId: string, untilMs: number) => void;
}

/** A compose failure as it crosses IPC: its message is the code alone. */
export class ComposeError extends Error {
  readonly code: ComposeErrorCode;
  constructor(code: ComposeErrorCode) {
    super(code);
    this.name = 'ComposeError';
    this.code = code;
  }
}

/** A save cut short because stop() began between its writer calls; it reports nothing. */
class SaveStopped extends Error {}

/** stop() waits this long for saves and sends in flight. */
const STOP_WAIT_MS = 3_000;
/** R45: a session ended by close can be resumed for COMPOSE_RESUME_WINDOW_MS, and only the newest this many. */
const RESUME_LIMIT = 20;

/** A send failure whose outcome is known: Gmail refused it, or gog never ran. */
const SEND_REFUSED: ReadonlySet<ComposeErrorCode> = new Set([
  'rate-limited',
  'compose-not-allowed',
  'reconnect-needed',
  'account-removed',
  'draft-gone',
]);

interface Session {
  composeId: string;
  accountId: string;
  /** The account's generation at open; every write checks it. */
  generation: number;
  writer: GogGmailWriter;
  /** Aborted when the composer ends: the writer's refresh fence then drops a late token. */
  abort: AbortController;
  /** How the first save creates the draft; the original message's id for a reply or forward. */
  creator: 'reply' | 'forward' | 'new';
  messageId: string | undefined;
  /** Every update of a reply passes `--quote`, or gog drops the quote. */
  quote: boolean;
  draftId: string | undefined;
  /** The composer's newest fields, and the ones Gmail last saved. */
  fields: ComposeFields;
  saved: ComposeFields | undefined;
  /** A forward's note at creation, and the original message gog wrote below it (an update drops it, so each carries it again). */
  forwardNote: string | undefined;
  forwardedText: string | undefined;
  attachments: ComposeAttachments;
  /** The file chooser is open: one at a time per composer (R32). */
  picking: boolean;
  /** Picks and removals still finding their draft parts' copies; Send and Close wait for them. */
  changes: Set<Promise<unknown>>;
  /** R37b: the code of a pick or removal that failed since Send began waiting for the changes in flight. */
  changeFailure: ComposeErrorCode | undefined;
  saving: Promise<boolean> | undefined;
  pending: boolean;
  lastSaveCode: ComposeErrorCode | undefined;
  retry: { handle: unknown; resolve: (retry: boolean) => void } | undefined;
  /** The Undo timer, while the window is open. */
  undo: unknown;
  /** `drafts send` and its outcome check, while running. */
  dispatching: Promise<void> | undefined;
  /** A Check again in flight. */
  checking: Promise<void> | undefined;
  /** From Send until its outcome is known; a second Send meanwhile is ignored. */
  sending: boolean;
  /** The send's outcome is unknown: only Check again settles it. */
  unknown: boolean;
  /** Gmail no longer has the draft: only Keep as new draft starts another. */
  gone: boolean;
  /** Discard is under way: the save queue stops and a pending Send does not arm. */
  discarding: boolean;
  /** The composer was closed; a session closed while a send is under way lives until it settles. */
  closed: boolean;
  /** The edited draft held only an HTML body (Edit draft). */
  htmlOnlyDraft: boolean;
  /** R49: the Reply, Reply all or Forward this session answers; a second open of it continues this session. */
  answering: { kind: ReplyKind; recordId: string } | undefined;
  /** R54: a close under way; an open that would continue this session waits for it first. */
  closing: Promise<'closed' | 'unsaved'> | undefined;
  /** D10: when the composer was last opened, saved or sent; it holds its account's reads for COMPOSE_HOLD_IDLE_MS after. */
  usedAt: number;
}

type ReplyKind = 'reply' | 'reply-all' | 'forward';

const EMPTY: ComposeFields = { to: '', cc: '', bcc: '', subject: '', body: '' };
const isBlank = (text: string): boolean => text.trim().length === 0;
const lower = (address: string): string => address.toLowerCase();

/** A failure for a log line: the compose code and where it came from, never the error's message. */
export function describeComposeError(error: unknown, code: ComposeErrorCode = composeErrorCode(error)): string {
  const { className, frame } = errorOrigin(error);
  return `${code} (${className} at ${frame})`;
}

function logFailure(what: string, code: ComposeErrorCode, error: unknown): void {
  console.warn(`[compose] ${what} failed: ${describeComposeError(error, code)}`);
}

export class GmailComposeService {
  private readonly sessions = new Map<string, Session>();
  /** R45: sessions ended by close, oldest first, with when they ended; a composer that outlives its session resumes it. */
  private readonly closedSessions = new Map<string, { session: Session; at: number }>();
  private stopping = false;
  /** D10: the accounts whose Gmail acquisition this service holds now, and the lease renewal timer while any is. */
  private readonly heldAccounts = new Set<string>();
  private holdTimer: unknown;

  constructor(private readonly deps: GmailComposeDeps) {}

  async open(target: ComposeTarget): Promise<ComposeSession> {
    if (target.kind === 'resume') return this.resume(target.composeId);
    const held = target.kind === 'new' ? undefined : gmailComposeTarget(this.deps.db(), target.recordId);
    const accountId = target.kind === 'new' ? target.accountId : held?.accountId;
    if (accountId === undefined) throw new ComposeError('account-removed');
    if (target.kind === 'draft' && held?.isDraft !== true) throw new ComposeError('draft-gone');
    const generation = this.deps.generation(accountId);
    const from = this.deps.accountAddress(accountId);
    if (generation === undefined || from === undefined) throw new ComposeError('account-removed');
    if (!this.deps.canSend(accountId)) throw new ComposeError('compose-not-allowed');
    const answering =
      held && (target.kind === 'reply' || target.kind === 'reply-all' || target.kind === 'forward')
        ? { kind: target.kind, recordId: held.recordId }
        : undefined;
    if (answering) {
      const continued = await this.continueAnswer(answering, accountId, generation, from, target);
      if (continued) return continued;
      this.refuseIfStopping();
    }
    const answer = held && answering ? this.answerFields(answering.kind, held, from) : undefined;
    if (answer === null) throw new ComposeError('helper-unavailable');
    const abort = new AbortController();
    const s: Session = {
      composeId: randomUUID(),
      accountId,
      generation,
      writer: this.writerFor(accountId, abort.signal),
      abort,
      creator: target.kind === 'forward' ? 'forward' : target.kind === 'new' ? 'new' : 'reply',
      messageId: answer ? held?.messageId : undefined,
      quote: target.kind === 'reply' || target.kind === 'reply-all',
      draftId: undefined,
      fields: answer ?? EMPTY,
      saved: undefined,
      forwardNote: undefined,
      forwardedText: undefined,
      attachments: new ComposeAttachments({
        copyOf: held ? this.copyIn(held.recordId) : () => Promise.resolve(undefined),
        fileSize: this.deps.fileSize,
      }),
      picking: false,
      changes: new Set(),
      changeFailure: undefined,
      saving: undefined,
      pending: false,
      lastSaveCode: undefined,
      retry: undefined,
      undo: undefined,
      dispatching: undefined,
      checking: undefined,
      sending: false,
      unknown: false,
      gone: false,
      discarding: false,
      closed: false,
      htmlOnlyDraft: false,
      answering,
      closing: undefined,
      usedAt: this.deps.now(),
    };
    // R29: a Forward carries the original's files; they are listed (and count toward 25 MB) from the start.
    if (held && target.kind === 'forward')
      s.attachments.setDraftParts(gmailForwardableAttachments(this.deps.db(), held.recordId));
    if (held && target.kind === 'draft') {
      try {
        const draftId = await this.w(s).findDraftByMessageId(held.messageId);
        this.refuseIfStopping();
        if (draftId === undefined) throw new ComposeError('draft-gone');
        // R41: one composer per draft. A draft an open composer already holds opens that composer's session.
        const live = [...this.sessions.values()].find(
          (other) => other.accountId === accountId && other.draftId === draftId && !other.closed,
        );
        if (live) {
          const kept = await this.liveAfterClose(live);
          this.refuseIfStopping();
          if (kept) {
            abort.abort();
            return this.used(live, this.sessionView(live, from, target, true));
          }
        }
        await this.loadDraft(s, draftId, held);
        this.refuseIfStopping();
      } catch (err) {
        abort.abort();
        const code = composeErrorCode(err);
        logFailure('open draft', code, err);
        throw new ComposeError(code);
      }
    }
    if (this.stopping) {
      abort.abort();
      this.refuseIfStopping();
    }
    this.sessions.set(s.composeId, s);
    this.reviewHolds();
    return this.sessionView(s, from, target, false);
  }

  /**
   * R49: one session per Reply, Reply all or Forward of a message, as R41 is one per draft. A composer unmounted with
   * its row (collapsed, recycled or refreshed) leaves its session open or closed; choosing the same action again
   * continues it, and its Gmail draft, instead of starting a second draft. A session being sent, settling an unknown
   * outcome or being discarded is not continued, nor one from before the account changed. A session whose close is
   * under way (R54: its composer unmounted) is handed out only once that close answered: live when it could not
   * save, else resumed from the closed list, so a reopened composer never holds a session about to end.
   */
  private async continueAnswer(
    answering: { kind: ReplyKind; recordId: string },
    accountId: string,
    generation: number,
    from: string,
    target: ComposeTarget,
  ): Promise<ComposeSession | undefined> {
    const same = (s: Session): boolean =>
      s.accountId === accountId &&
      s.generation === generation &&
      s.answering?.kind === answering.kind &&
      s.answering.recordId === answering.recordId;
    const live = [...this.sessions.values()].find(
      (s) => same(s) && !s.closed && !s.sending && !s.unknown && !s.discarding,
    );
    if (live) {
      const kept = await this.liveAfterClose(live);
      // R55b: stop() may have begun while the close ran; nothing is handed out after it.
      this.refuseIfStopping();
      if (kept) return this.used(live, this.sessionView(live, from, target, true));
      return this.continueAnswer(answering, accountId, generation, from, target);
    }
    this.pruneClosed();
    const closed = [...this.closedSessions.values()].reverse().find(({ session }) => same(session));
    return closed ? this.resume(closed.session.composeId, target) : undefined;
  }

  /** R55: once stop() has begun no composer opens: Brief is quitting. */
  private refuseIfStopping(): void {
    if (this.stopping) throw new ComposeError('helper-unavailable');
  }

  /** R54: waits for a close under way; whether the session is still open afterwards (its close could not save). */
  private async liveAfterClose(s: Session): Promise<boolean> {
    while (s.closing) await s.closing.catch(() => undefined);
    return this.sessions.get(s.composeId) === s && !s.closed;
  }

  private sessionView(s: Session, from: string, target: ComposeTarget, reused: boolean): ComposeSession {
    return {
      composeId: s.composeId,
      accountId: s.accountId,
      from,
      target,
      fields: { ...s.fields },
      attachments: s.attachments.list(),
      htmlOnlyDraft: s.htmlOnlyDraft,
      reused,
    };
  }

  async save(composeId: string, fields: ComposeFields): Promise<void> {
    const s = this.sessions.get(composeId);
    if (!s || s.closed || s.sending || this.stopping) return;
    s.fields = fields;
    this.used(s);
    await this.flush(s);
  }

  async send(composeId: string): Promise<void> {
    const s = this.sessions.get(composeId);
    if (!s || s.closed || s.sending || s.undo !== undefined || this.stopping) return;
    s.sending = true;
    this.used(s);
    const blocked = this.sendBlocker(s);
    if (blocked) {
      s.sending = false;
      this.emit(s, { state: 'not-sent', code: blocked });
      return;
    }
    // A pick or removal still finding its copies is part of the last changes Send sends.
    const waited = s.changes.size > 0;
    s.changeFailure = undefined;
    await this.changesSettled(s);
    // R37a: Discard, abandon or stop came while those changes landed: nothing is saved or armed.
    if (s.discarding || this.stopping || this.sessions.get(s.composeId) !== s) {
      s.sending = false;
      return;
    }
    // R37b: a change the user asked for failed (a removal kept its part): what Gmail holds is not what they meant.
    const failed = waited ? s.changeFailure : undefined;
    if (failed !== undefined) {
      s.sending = false;
      this.emit(s, { state: 'not-sent', code: failed });
      return;
    }
    const ok = await this.flush(s);
    // Discard, abandon or stop came while the last changes were saving: nothing is armed.
    if (s.discarding || this.stopping || this.sessions.get(s.composeId) !== s) {
      s.sending = false;
      return;
    }
    // Send sends the composer's last changes, or nothing.
    if (!ok || s.draftId === undefined || !this.isSaved(s)) {
      s.sending = false;
      // A draft Gmail no longer has keeps its own status (Keep as new draft).
      if (s.lastSaveCode !== 'draft-gone') {
        this.emit(s, { state: 'not-sent', code: s.lastSaveCode ?? 'helper-unavailable' });
      }
      if (s.closed) this.end(s);
      return;
    }
    const sendsAt = this.deps.now() + UNDO_SEND_MS;
    s.undo = this.deps.setTimer(() => {
      s.undo = undefined;
      s.dispatching = this.dispatch(s).finally(() => {
        s.dispatching = undefined;
      });
    }, UNDO_SEND_MS);
    this.emit(s, { state: 'undo', sendsAt });
  }

  undo(composeId: string): void {
    const s = this.sessions.get(composeId);
    if (!s || s.undo === undefined) return;
    this.deps.clearTimer(s.undo);
    s.undo = undefined;
    s.sending = false;
    this.emit(s, { state: 'saved', at: this.deps.now() });
    if (s.closed) this.end(s);
  }

  /** Check again, one at a time. */
  checkSent(composeId: string): Promise<void> {
    const s = this.sessions.get(composeId);
    const draftId = s?.draftId;
    if (!s || !s.unknown || draftId === undefined || this.stopping) return Promise.resolve();
    s.checking ??= this.settleOutcome(s, draftId).finally(() => {
      s.checking = undefined;
    });
    return s.checking;
  }

  async keepAsNewDraft(composeId: string): Promise<void> {
    const s = this.sessions.get(composeId);
    if (!s || s.closed || s.sending || !s.gone || this.stopping) return;
    if (s.saving) await s.saving;
    s.gone = false;
    s.draftId = undefined;
    s.creator = 'new';
    s.messageId = undefined;
    s.quote = false;
    s.saved = undefined;
    s.attachments.rewriteAll();
    await this.flush(s);
  }

  /** R23 "Leave anyway": drops the composer without saving or deleting; an armed Undo is cancelled (not sent). */
  abandon(composeId: string): void {
    const s = this.sessions.get(composeId);
    if (!s) return;
    if (s.undo !== undefined) {
      this.deps.clearTimer(s.undo);
      s.undo = undefined;
      s.sending = false;
    }
    if (s.dispatching || s.unknown) {
      // A send under way is left to settle; an unknown one gets its last check.
      s.closed = true;
      if (s.unknown) void this.checkSent(composeId);
      return;
    }
    this.end(s);
  }

  async discard(composeId: string): Promise<void> {
    const s = this.sessions.get(composeId);
    if (!s || this.stopping || s.dispatching || s.checking) return;
    s.discarding = true;
    s.closed = true;
    this.cancelRetry(s);
    if (s.undo !== undefined) {
      this.deps.clearTimer(s.undo);
      s.undo = undefined;
    }
    if (s.saving) await s.saving;
    if (s.draftId !== undefined) {
      try {
        await this.w(s).deleteDraft(s.draftId);
      } catch (err) {
        const code = composeErrorCode(err);
        // Gone already, or its account was disconnected: the composer just ends.
        if (code !== 'draft-gone' && code !== 'account-removed') {
          logFailure('discard', code, err);
          s.discarding = false;
          s.closed = false;
          if (!s.unknown) s.sending = false;
          s.lastSaveCode = code;
          this.emit(s, { state: 'save-failed', code });
          throw new ComposeError(code);
        }
      }
    }
    this.end(s);
    this.emit(s, { state: 'closed' });
  }

  async close(composeId: string, fields: ComposeFields): Promise<'closed' | 'unsaved'> {
    const s = this.sessions.get(composeId);
    if (!s) return 'closed';
    // R54: an open that would continue this session waits for this close (`liveAfterClose`).
    const closing = this.closeSession(s, composeId, fields);
    s.closing = closing;
    try {
      return await closing;
    } finally {
      if (s.closing === closing) s.closing = undefined;
    }
  }

  private async closeSession(s: Session, composeId: string, fields: ComposeFields): Promise<'closed' | 'unsaved'> {
    // A pick or removal still finding its copies lands before Close saves.
    await this.changesSettled(s);
    if (this.sessions.get(composeId) !== s) return 'closed';
    if (s.sending && s.undo === undefined && !s.dispatching && !s.unknown) {
      // R28: the pre-send save carries these fields; Close answers once it is known whether they saved.
      s.fields = fields;
      const ok = await this.flush(s);
      if (s.undo !== undefined || s.dispatching || s.unknown) {
        s.closed = true; // the send armed: the session lives until it settles
        return 'closed';
      }
      if (this.sessions.get(s.composeId) !== s) return 'closed';
      if (!ok || !this.isSaved(s)) return 'unsaved';
      this.endClosed(s);
      return 'closed';
    }
    if (s.sending) {
      // During Undo or an unknown outcome the session lives on until its send settles.
      s.closed = true;
      if (s.unknown) await this.checkSent(composeId);
      return 'closed';
    }
    s.fields = fields;
    if (!(await this.flush(s))) return 'unsaved';
    this.endClosed(s);
    return 'closed';
  }

  /**
   * R45: brings back a session close ended, within COMPOSE_RESUME_WINDOW_MS, with its id, fields, draft and attachment set,
   * so its next save updates the same Gmail draft. Discard, a send, abandon and stop() leave nothing to resume.
   */
  private async resume(
    composeId: string,
    target: ComposeTarget = { kind: 'resume', composeId },
  ): Promise<ComposeSession> {
    this.pruneClosed();
    const kept = this.closedSessions.get(composeId);
    if (!kept || this.stopping) throw new ComposeError('draft-gone');
    const s = kept.session;
    const generation = this.deps.generation(s.accountId);
    const from = this.deps.accountAddress(s.accountId);
    if (generation === undefined || from === undefined || generation !== s.generation)
      throw new ComposeError('account-removed');
    if (!this.deps.canSend(s.accountId)) throw new ComposeError('compose-not-allowed');
    this.closedSessions.delete(composeId);
    // R41: the draft was opened again meanwhile (Edit draft): that session is the one to continue.
    const live =
      s.draftId === undefined
        ? undefined
        : [...this.sessions.values()].find(
            (other) => other.accountId === s.accountId && other.draftId === s.draftId && !other.closed,
          );
    if (live) {
      const kept = await this.liveAfterClose(live);
      // R55c: the wait may have outlasted the account or the app; check both again.
      if (this.stopping) throw new ComposeError('draft-gone');
      if (this.deps.generation(s.accountId) !== s.generation) throw new ComposeError('account-removed');
      if (kept) return this.used(live, this.sessionView(live, from, target, true));
    }
    const abort = new AbortController();
    s.writer = this.writerFor(s.accountId, abort.signal);
    s.abort = abort;
    s.closed = false;
    s.sending = false;
    s.unknown = false;
    s.discarding = false;
    s.picking = false;
    s.pending = false;
    s.saving = undefined;
    s.retry = undefined;
    s.undo = undefined;
    s.dispatching = undefined;
    s.checking = undefined;
    s.changes = new Set();
    s.changeFailure = undefined;
    this.sessions.set(composeId, s);
    return this.used(s, this.sessionView(s, from, target, true));
  }

  private endClosed(s: Session): void {
    this.end(s);
    this.closedSessions.delete(s.composeId);
    this.closedSessions.set(s.composeId, { session: s, at: this.deps.now() });
    this.pruneClosed();
  }

  private pruneClosed(): void {
    const now = this.deps.now();
    for (const [composeId, { at }] of this.closedSessions)
      if (now - at > COMPOSE_RESUME_WINDOW_MS) this.closedSessions.delete(composeId);
    while (this.closedSessions.size > RESUME_LIMIT) {
      const oldest = this.closedSessions.keys().next().value;
      if (oldest === undefined) break;
      this.closedSessions.delete(oldest);
    }
  }

  /**
   * The window gets ids, names and sizes; main keeps the paths. A change is saved at once, like typing. One chooser
   * per composer: a pick while one is open answers with the set as it is.
   */
  async pickAttachments(composeId: string): Promise<ComposeAttachmentPick> {
    const s = this.changeable(composeId);
    if (!s || s.picking) return this.unpicked(composeId);
    s.picking = true;
    let paths: string[];
    try {
      paths = await this.deps.pickFiles();
    } catch (err) {
      logFailure('attachment chooser', 'helper-unavailable', err);
      throw new ComposeError('helper-unavailable');
    } finally {
      s.picking = false;
    }
    if (this.changeable(composeId) !== s) return this.unpicked(composeId);
    // Finding a draft part's copy waits on the disk: Send and Close wait for it; Discard, abandon and stop() drop it.
    const added = await this.changing(
      s,
      s.attachments.add(paths, () => this.admits(s)),
    );
    if (added === 'stale') return this.unpicked(composeId);
    if (added === 'no-copy') throw new ComposeError('helper-unavailable');
    if (s.attachments.changed) void this.flush(s);
    return { attachments: s.attachments.list(), ...added };
  }

  /** Rejects `helper-unavailable`, the set unchanged, when it would keep a draft part Brief holds no copy of (D7). */
  async removeAttachment(composeId: string, attachmentId: string): Promise<ComposeAttachment[]> {
    const s = this.changeable(composeId);
    if (!s) return this.sessions.get(composeId)?.attachments.list() ?? [];
    const removed = await this.changing(
      s,
      s.attachments.remove(attachmentId, () => this.admits(s)),
    );
    if (removed === 'no-copy') throw new ComposeError('helper-unavailable');
    if (removed === 'removed') void this.flush(s);
    return s.attachments.list();
  }

  /** Gmail accounts allowed to send. */
  accounts(): ComposeAccount[] {
    const db = this.deps.db();
    const allowed: ComposeAccount[] = [];
    for (const key of googleAccountKeys(db)) {
      const gmail = googleSourceAccounts(db, key).gmail;
      if (!gmail) continue;
      const address = this.deps.accountAddress(gmail.id);
      if (address === undefined || this.deps.generation(gmail.id) === undefined) continue;
      if (this.deps.canSend(gmail.id)) allowed.push({ accountId: gmail.id, address });
    }
    return allowed;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.closedSessions.clear();
    const running: Array<Promise<unknown>> = [];
    for (const s of this.sessions.values()) {
      if (s.undo !== undefined) {
        this.deps.clearTimer(s.undo);
        s.undo = undefined;
        s.sending = false;
      }
      this.cancelRetry(s);
      for (const p of [s.saving, s.dispatching, s.checking]) if (p) running.push(p);
    }
    if (running.length > 0) {
      let handle: unknown;
      await Promise.race([
        Promise.allSettled(running),
        new Promise<void>((resolve) => {
          handle = this.deps.setTimer(resolve, STOP_WAIT_MS);
        }),
      ]);
      this.deps.clearTimer(handle);
    }
    for (const s of [...this.sessions.values()]) this.end(s);
    this.reviewHolds();
  }

  // ─── opening ──────────────────────────────────────────────────────────────

  private writerFor(accountId: string, signal: AbortSignal): GogGmailWriter {
    let writer: GogGmailWriter | null;
    try {
      writer = this.deps.writerFor(accountId, signal);
    } catch (err) {
      // buildGmailWriter's two refusals (ruling R22); anything else maps as a write failure.
      const message = err instanceof Error ? err.message : undefined;
      const code: ComposeErrorCode =
        message === 'reconnect-needed'
          ? 'reconnect-needed'
          : isGmailNotConfigured(message)
            ? 'helper-unavailable'
            : composeErrorCode(err);
      logFailure('writer', code, err);
      throw new ComposeError(code);
    }
    if (writer === null) throw new ComposeError('compose-not-allowed');
    return writer;
  }

  /** Edit draft: the draft whose current message is the held one (`draftId`), as Gmail holds it. */
  private async loadDraft(s: Session, draftId: string, held: GmailComposeTarget): Promise<void> {
    const draft = await this.w(s).getDraft(draftId);
    if (draft === 'gone') throw new ComposeError('draft-gone');
    const body = draft.bodyHtmlOnly
      ? held.bodyFormat === 'html'
        ? toMarkdown(held.body, { format: 'html' })
        : held.body
      : draft.bodyText;
    s.draftId = draftId;
    s.fields = {
      to: draft.to.join(', '),
      cc: draft.cc.join(', '),
      bcc: draft.bcc.join(', '),
      subject: draft.subject,
      body,
    };
    s.saved = { ...s.fields };
    s.attachments.setDraftParts(draft.attachments);
    s.htmlOnlyDraft = draft.bodyHtmlOnly;
  }

  /**
   * Reply, Reply all and Forward's opening fields, from the held message; null when a reply has no
   * stored sender to answer (R27).
   *
   *   • R75: whom a reply answers is the message's stored Reply-To when it has one, else its sender.
   *   • R79: a message is the account's own only when the From account sent it; another of the user's addresses is
   *     answered like anyone else. The account's own message is answered to its recipients (R71: the account itself
   *     when none remain).
   *   • Reply all adds the other recipients, less the user's own addresses (ownAddresses).
   */
  private answerFields(
    kind: 'reply' | 'reply-all' | 'forward',
    held: GmailComposeTarget,
    from: string,
  ): ComposeFields | null {
    if (kind === 'forward') return { ...EMPTY, subject: prefixed('Fwd: ', /^fwd?:/i, held.subject) };
    const self = lower(from);
    const own = new Set([...ownAddresses(this.deps.db()), from].map(lower));
    const of = (role: 'sender' | 'to' | 'cc'): string[] =>
      held.participants.filter((p) => p.role === role).map((p) => p.address);
    if (of('sender').length === 0) return null;
    /** `list` less the addresses in `drop` and repeats, in order. */
    const unique = (list: readonly string[], drop: ReadonlySet<string>): string[] => {
      const seen = new Set(drop);
      return list.filter((a) => {
        if (seen.has(lower(a))) return false;
        seen.add(lower(a));
        return true;
      });
    };
    const ownMessage = of('sender').every((a) => lower(a) === self);
    const replyTo = parseAddressList(held.replyTo).valid;
    // Whom the message asks a reply to go to; only the From account itself is left out of it.
    const answered = ownMessage ? [] : unique(replyTo.length > 0 ? replyTo : of('sender'), new Set([self]));
    const to =
      kind === 'reply'
        ? ownMessage
          ? unique(of('to'), own)
          : answered
        : [...answered, ...unique(of('to'), new Set([...own, ...answered.map(lower)]))];
    const cc = kind === 'reply-all' ? unique(of('cc'), new Set([...own, ...to.map(lower)])) : [];
    // R71: the account's own message to itself only is answered to the account, as Gmail does.
    if (to.length === 0 && cc.length === 0) to.push(from);
    return { ...EMPTY, to: to.join(', '), cc: cc.join(', '), subject: prefixed('Re: ', /^re:/i, held.subject) };
  }

  // ─── saving ───────────────────────────────────────────────────────────────

  /** Saves the newest fields, after the save in flight when there is one. True when they are saved (or there is nothing to save). */
  private flush(s: Session): Promise<boolean> {
    // D10: every save path (typing, Send, an attachment change, Keep as new draft, Close) is use: it holds the
    // account's reads again even after an idle lift.
    this.used(s);
    if (s.saving) {
      s.pending = true;
      return s.saving;
    }
    const run = async (): Promise<boolean> => {
      try {
        let ok: boolean;
        do {
          s.pending = false;
          ok = await this.saveOnce(s);
          // A pending Send keeps the queue draining after Close; Discard and stop() end it.
        } while (s.pending && !this.stopping && !s.discarding && (!s.closed || s.sending));
        return ok;
      } finally {
        s.saving = undefined;
        // D10: a save that just ended counts as the composer's last use.
        s.usedAt = this.deps.now();
      }
    };
    s.saving = run();
    return s.saving;
  }

  private async saveOnce(s: Session): Promise<boolean> {
    const fields = s.fields;
    if (this.isSaved(s)) return true;
    // Nothing is written before the first words (gog refuses a draft without a body).
    if (s.draftId === undefined && isBlank(fields.body)) return true;
    // Nothing is written once stop() has begun.
    if (this.stopping) return false;
    const draft = draftFieldsOf(fields);
    const refused: ComposeErrorCode | undefined =
      draft === undefined
        ? 'invalid-address'
        : s.draftId === undefined && s.creator === 'new' && isBlank(fields.subject)
          ? 'subject-required'
          : undefined;
    if (refused || draft === undefined) {
      s.lastSaveCode = refused ?? 'invalid-address';
      this.emit(s, { state: 'save-failed', code: s.lastSaveCode });
      return false;
    }
    this.emit(s, { state: 'saving' });
    for (let attempt = 0; ; attempt += 1) {
      try {
        const reportAttachments = await this.write(s, draft);
        s.saved = fields;
        s.lastSaveCode = undefined;
        this.emit(s, {
          state: 'saved',
          at: this.deps.now(),
          ...(reportAttachments ? { attachments: s.attachments.list() } : {}),
        });
        return true;
      } catch (err) {
        // A save abandoned by stop() or abandon() ended with its session: nothing to report.
        if (err instanceof SaveStopped || (s.abort.signal.aborted && !(err instanceof ComposeError))) return false;
        const code = composeErrorCode(err);
        const delay = SAVE_RETRY_DELAYS_MS[attempt];
        if (code === 'rate-limited' && delay !== undefined && (await this.wait(s, delay))) continue;
        logFailure('save', code, err);
        s.lastSaveCode = code;
        this.emit(
          s,
          code === 'draft-gone' && s.draftId !== undefined ? { state: 'draft-gone' } : { state: 'save-failed', code },
        );
        return false;
      }
    }
  }

  /** Writes the draft; true when the draft's attachment set was made, changed or read again (the status reports it). */
  private async write(s: Session, draft: GmailDraftFields): Promise<boolean> {
    // Every attachment is checked (picked files read again) before any Gmail call.
    let plan = await this.attachPlan(s, s.draftId === undefined);
    if (s.draftId !== undefined) {
      // A forward is never updated without its original message (an update drops it).
      const reread = s.creator === 'forward' && s.forwardedText === undefined;
      if (reread) {
        await this.readCreated(s, s.draftId);
        this.haltIfStopping();
        plan = await this.attachPlan(s);
      }
      await this.w(s).updateDraft(s.draftId, this.updateOf(s, { ...draft, ...plan.paths }));
      s.attachments.written(plan.version);
      return reread || plan.paths.attachPaths !== undefined;
    }
    if (s.creator === 'new' || s.messageId === undefined) {
      s.draftId = (await this.w(s).createDraft({ ...this.withForwarded(s, draft), ...plan.paths })).draftId;
      s.attachments.written(plan.version);
      return true;
    }
    // gog's forward takes no paths: a changed set goes on the update below, once Gmail's own set is read.
    const ref =
      s.creator === 'forward'
        ? await this.w(s).forwardDraft(s.messageId, draft)
        : await this.w(s).replyDraft(s.messageId, { ...draft, ...plan.paths });
    s.draftId = ref.draftId;
    if (s.creator === 'reply') s.attachments.written(plan.version);
    if (s.creator === 'forward') s.forwardNote = draft.body;
    const made = await this.readCreated(s, ref.draftId);
    this.haltIfStopping();
    const forwardPlan = s.creator === 'forward' ? await this.attachPlan(s) : undefined;
    const exact =
      sameAddresses(made.to, draft.to) &&
      sameAddresses(made.cc, draft.cc) &&
      sameAddresses(made.bcc, draft.bcc) &&
      made.subject === draft.subject;
    if (!exact || forwardPlan?.paths.attachPaths !== undefined) {
      await this.w(s).updateDraft(ref.draftId, this.updateOf(s, { ...draft, ...forwardPlan?.paths }));
      if (forwardPlan) s.attachments.written(forwardPlan.version);
    }
    return true;
  }

  /** The draft gog just made: a forward keeps its original message, and lists the files Gmail holds (R29). */
  private async readCreated(s: Session, draftId: string): Promise<GmailDraft> {
    const made = await this.w(s).getDraft(draftId);
    if (made === 'gone') throw new ComposeError('draft-gone');
    if (s.creator === 'forward') {
      s.forwardedText = forwardedPart(made.bodyText, s.forwardNote ?? '');
      s.attachments.reconcile(made.attachments);
    }
    return made;
  }

  /**
   * The attachment paths this write passes (none while the set is unchanged); `creating` drops an empty list,
   * since a new draft has nothing to clear. Throws when the set cannot be written.
   */
  private async attachPlan(
    s: Session,
    creating = false,
  ): Promise<{ paths: Pick<GmailDraftFields, 'attachPaths'>; version: number }> {
    const plan = await s.attachments.plan();
    if ('refused' in plan) throw new ComposeError(plan.refused);
    const { attachPaths, version } = plan;
    const pass = attachPaths !== undefined && !(creating && attachPaths.length === 0);
    return { paths: pass ? { attachPaths } : {}, version };
  }

  /** R28: once stop() has begun, a save does not make its second writer call. */
  private haltIfStopping(): void {
    if (this.stopping) throw new SaveStopped();
  }

  private withForwarded(s: Session, draft: GmailDraftFields): GmailDraftFields {
    return s.forwardedText === undefined ? draft : { ...draft, body: `${draft.body}\n\n${s.forwardedText}` };
  }

  private updateOf(s: Session, draft: GmailDraftFields): GmailDraftFields {
    return { ...this.withForwarded(s, draft), ...(s.quote ? { quote: true } : {}) };
  }

  /** Waits a save retry's delay; false when stop(), Discard or the session's end cancelled it. */
  private wait(s: Session, ms: number): Promise<boolean> {
    if (this.stopping || s.discarding || s.abort.signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const handle = this.deps.setTimer(() => {
        s.retry = undefined;
        resolve(true);
      }, ms);
      s.retry = { handle, resolve };
    });
  }

  private cancelRetry(s: Session): void {
    if (!s.retry) return;
    this.deps.clearTimer(s.retry.handle);
    s.retry.resolve(false);
    s.retry = undefined;
  }

  // ─── sending ──────────────────────────────────────────────────────────────

  private sendBlocker(s: Session): ComposeErrorCode | undefined {
    const lists = [s.fields.to, s.fields.cc, s.fields.bcc].map(parseAddressList);
    if (lists.some((l) => l.invalid.length > 0) || lists.every((l) => l.valid.length === 0)) return 'invalid-address';
    if (isBlank(s.fields.subject)) return 'subject-required';
    if (s.draftId === undefined && isBlank(s.fields.body)) return 'body-required';
    return undefined;
  }

  /** The Undo window closed: `drafts send`, exactly once. */
  private async dispatch(s: Session): Promise<void> {
    const draftId = s.draftId;
    if (draftId === undefined) return;
    this.emit(s, { state: 'sending' });
    try {
      await this.w(s).sendDraft(draftId);
    } catch (err) {
      const code = composeErrorCode(err);
      logFailure('send', code, err);
      const neverRan = err instanceof Error && err.name === 'GogBinaryMissingError';
      if (SEND_REFUSED.has(code) || neverRan) {
        s.sending = false;
        this.emit(s, code === 'draft-gone' ? { state: 'draft-gone' } : { state: 'not-sent', code });
        if (s.closed) this.end(s);
        return;
      }
      await this.settleOutcome(s, draftId);
      return;
    }
    this.sent(s);
  }

  /** Whether an unknown send happened: Gmail drops a draft once it is sent. */
  private async settleOutcome(s: Session, draftId: string): Promise<void> {
    let draft: GmailDraft | 'gone';
    try {
      draft = await this.w(s).getDraft(draftId);
    } catch (err) {
      logFailure('send check', composeErrorCode(err), err);
      s.unknown = true;
      this.emit(s, { state: 'unknown' });
      if (s.closed) this.end(s);
      return;
    }
    if (draft === 'gone') {
      this.sent(s);
      return;
    }
    s.unknown = false;
    s.sending = false;
    this.emit(s, { state: 'not-sent', code: 'send-outcome-unknown' });
    if (s.closed) this.end(s);
  }

  private sent(s: Session): void {
    s.unknown = false;
    this.emit(s, { state: 'sent' });
    this.deps.requestCheck(s.accountId);
    this.end(s);
  }

  // ─── shared ───────────────────────────────────────────────────────────────

  /** Gmail holds the composer's newest fields and attachments. */
  private isSaved(s: Session): boolean {
    return s.saved !== undefined && sameFields(s.saved, s.fields) && !s.attachments.changed;
  }

  private unpicked(composeId: string): ComposeAttachmentPick {
    return { attachments: this.sessions.get(composeId)?.attachments.list() ?? [], refused: 0, unreadable: 0 };
  }

  /** An attachment change under way, tracked until it settles; one that could not be made is noted for Send (R37b). */
  private changing<T>(s: Session, change: Promise<T>): Promise<T> {
    s.changes.add(change);
    change.then(
      (outcome) => {
        s.changes.delete(change);
        if (outcome === 'no-copy') s.changeFailure = 'helper-unavailable';
      },
      (err: unknown) => {
        s.changes.delete(change);
        s.changeFailure = composeErrorCode(err);
      },
    );
    return change;
  }

  /** Waits for every pick and removal under way (one may start another's retry). */
  private async changesSettled(s: Session): Promise<void> {
    while (s.changes.size > 0) await Promise.allSettled([...s.changes]);
  }

  /**
   * An attachment change that started may still land: its composer is open and not being discarded, and stop()
   * has not begun. A Send or Close that came meanwhile waits for it (changesSettled).
   */
  private admits(s: Session): boolean {
    return this.sessions.get(s.composeId) === s && !s.discarding && !this.stopping;
  }

  /** The session whose attachments may change now: open, not sending, and not stopping. */
  private changeable(composeId: string): Session | undefined {
    const s = this.sessions.get(composeId);
    return s && !s.closed && !s.sending && !this.stopping ? s : undefined;
  }

  /** A draft part's verified copy: the stored attachment of `recordId` (the forwarded or edited message) it came from. */
  private copyIn(recordId: string): CopyOf {
    return async ({ name, size }) => {
      const stored = gmailForwardedAttachment(this.deps.db(), recordId, name, size);
      return stored && (await this.deps.attachmentCopyPath(stored.attachmentId));
    };
  }

  /** The session's writer, only while its account is the one it opened on. */
  private w(s: Session): GogGmailWriter {
    if (this.deps.generation(s.accountId) !== s.generation) {
      s.abort.abort();
      throw new ComposeError('account-removed');
    }
    return s.writer;
  }

  private end(s: Session): void {
    this.cancelRetry(s);
    if (s.undo !== undefined) this.deps.clearTimer(s.undo);
    s.undo = undefined;
    s.closed = true;
    s.abort.abort();
    this.sessions.delete(s.composeId);
    this.reviewHolds();
  }

  // ─── D10: the read hold ─────────────────────────────────────────────────────

  /** Notes an open, save or send of `s` (its account's reads are held again), and passes `value` through. */
  private used<T>(s: Session, value?: T): T {
    s.usedAt = this.deps.now();
    this.reviewHolds();
    return value as T;
  }

  /**
   * Whether `s` holds its account's acquisition: a live composer opened, saved or sent in the last
   * COMPOSE_HOLD_IDLE_MS, or one with a save, Undo or send in flight. A closed session kept for resume is not in
   * `sessions` and holds nothing.
   */
  private holdsReads(s: Session, now: number): boolean {
    if (s.saving || s.retry || s.undo !== undefined || s.dispatching || s.checking) return true;
    return !s.closed && now - s.usedAt < COMPOSE_HOLD_IDLE_MS;
  }

  /**
   * Holds each account a session holds, lifts each that no longer is, and keeps the renewal timer running while any
   * is held; `renew` sends every held account a fresh lease.
   */
  private reviewHolds(renew = false): void {
    const now = this.deps.now();
    const holding = new Set<string>();
    if (!this.stopping) for (const s of this.sessions.values()) if (this.holdsReads(s, now)) holding.add(s.accountId);
    for (const accountId of holding) {
      if (!renew && this.heldAccounts.has(accountId)) continue;
      this.heldAccounts.add(accountId);
      this.deps.holdReads(accountId, now + COMPOSE_HOLD_LEASE_MS);
    }
    for (const accountId of [...this.heldAccounts]) {
      if (holding.has(accountId)) continue;
      this.heldAccounts.delete(accountId);
      this.deps.holdReads(accountId, 0);
    }
    if (this.heldAccounts.size > 0 && this.holdTimer === undefined) {
      this.holdTimer = this.deps.setTimer(() => {
        this.holdTimer = undefined;
        this.reviewHolds(true);
      }, COMPOSE_HOLD_RENEW_MS);
    } else if (this.heldAccounts.size === 0 && this.holdTimer !== undefined) {
      this.deps.clearTimer(this.holdTimer);
      this.holdTimer = undefined;
    }
  }

  private emit(s: Session, state: ComposeState): void {
    if (state.state === 'draft-gone') s.gone = true;
    this.deps.send('onComposeStatus', { composeId: s.composeId, ...state });
  }
}

/** `Re: ` / `Fwd: ` before a subject that does not already start with it. */
function prefixed(prefix: string, already: RegExp, subject: string): string {
  return already.test(subject.trim()) ? subject : `${prefix}${subject}`;
}

/** The writer's fields; undefined when an address field holds something that is not an address. */
function draftFieldsOf(fields: ComposeFields): GmailDraftFields | undefined {
  const [to, cc, bcc] = [fields.to, fields.cc, fields.bcc].map(parseAddressList);
  if (!to || !cc || !bcc || [to, cc, bcc].some((l) => l.invalid.length > 0)) return undefined;
  return { to: to.valid, cc: cc.valid, bcc: bcc.valid, subject: fields.subject, body: fields.body };
}

function sameFields(a: ComposeFields, b: ComposeFields): boolean {
  return a.to === b.to && a.cc === b.cc && a.bcc === b.bcc && a.subject === b.subject && a.body === b.body;
}

function sameAddresses(a: readonly string[], b: readonly string[]): boolean {
  const x = a.map(lower).sort();
  const y = b.map(lower).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** The line Gmail (and gog) writes above a forwarded message. */
const FORWARD_MARKER = /^-{10} Forwarded message -{9}[ \t]*$/gm;

/**
 * A new forward's text after the user's note: the original message gog wrote below it (R77). Found by Gmail's forward
 * marker line, the first one past the note when the text still starts with it (gog may trim or normalise the note);
 * without a marker, the text after the note, or all of it.
 */
function forwardedPart(bodyText: string, note: string): string {
  const text = bodyText.replace(/\r\n/g, '\n');
  const lead = note.replace(/\r\n/g, '\n');
  const after = text.startsWith(lead) ? lead.length : 0;
  for (const match of text.matchAll(FORWARD_MARKER)) if (match.index >= after) return text.slice(match.index);
  return text.startsWith(lead) ? text.slice(lead.length).replace(/^\n+/, '') : text;
}
