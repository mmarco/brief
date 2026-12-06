/**
 * Gmail compose requests (add-gmail-compose D5): the window's composers reach
 * main's GmailComposeService here, and Enable sending asks Google for the
 * compose grant. Every request is an effect; the window passes stored record
 * ids, composer ids and attachment ids, never a Gmail id, path or token.
 *
 *   • composeOpen refuses a record of another source (`compose-not-allowed`)
 *     before the service resolves it.
 *   • Each write request is fenced on the account the composer opened on: once
 *     that account is gone, removing, or connected again (a new generation),
 *     the request rejects `account-removed` before the service is asked, and
 *     the composer is dropped without a write. The service checks the same
 *     generation again before every writer call.
 *   • A failure crosses IPC as `Error(<ComposeErrorCode>)`; its log line
 *     carries the code and origin only (describeComposeError).
 *   • Enable sending holds Google's sign-in slot like Grant access to all, so
 *     Settings' Cancel and quit abort its consent; while another Google
 *     sign-in is under way it asks nothing and answers `busy` (R35).
 */
import type { Db } from '../../db/index.js';
import { getSourceRecord } from '../../db/source/sourceRecords.js';
import type {
  ComposeErrorCode,
  ComposeFields,
  ComposeStatus,
  ComposeTarget,
  EnableSendingResult,
} from '../../shared/web/gmailCompose.js';
import { composeErrorCode, errorOrigin } from '../sourceSyncErrors.js';
import { ComposeError, describeComposeError, type GmailComposeService } from '../gmailCompose.js';
import type { ComposeQuitAnswer } from '../composeQuit.js';
import { SIGN_IN } from '../sources/google/model.js';
import type { RunSlots } from '../sources/runSlots.js';
import type { SendEvent } from './events.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type GmailComposeRequest = keyof ReturnType<typeof createGmailComposeIpc>;

export interface GmailComposeOperations {
  service: GmailComposeService;
  /** The account's generation now; undefined once it is gone or being removed. */
  generation(accountId: string): number | undefined;
  /** The Google account (its address) behind a Gmail source account; undefined for any other account. */
  gmailKey(accountId: string): string | undefined;
  /** Main's run slots: a consent holds Google's sign-in slot (SIGN_IN). */
  runs: RunSlots;
  /** A Google consent is under way elsewhere (GoogleConnection.signInPending). */
  signInPending(): boolean;
  /** One Google consent for every service when `key`'s credential lacks `scope` (GoogleConnection.ensureScope). */
  ensureScope(key: string, scope: 'gmailCompose', signal: AbortSignal): Promise<{ granted: ReadonlySet<string> }>;
  /** Settings re-reads its rows: a new grant changes the Gmail entry's sending state. */
  statusChanged(): void;
  /** Calls `listener` with each composer the service ended itself (sent, or closed by Discard). */
  ended(listener: (composeId: string) => void): void;
  /** The compose guard's answer to a quit (R76; src/main/composeQuit.ts). */
  quitAnswer(answer: ComposeQuitAnswer): void;
}

/**
 * The retired Gmail service's status sender, watched for a composer's end (`sent`, `closed`). The new neutral
 * compose runtime owns renderer status events; legacy statuses must never cross that boundary.
 */
export function composeEndWatcher(_send: SendEvent): Pick<GmailComposeOperations, 'ended'> & {
  send: (name: 'onComposeStatus', status: ComposeStatus) => void;
} {
  const listeners = new Set<(composeId: string) => void>();
  const watched = (_name: 'onComposeStatus', status: ComposeStatus): void => {
    if (status?.state === 'sent' || status?.state === 'closed')
      for (const listener of listeners) listener(status.composeId);
  };
  return { send: watched, ended: (listener) => void listeners.add(listener) };
}

export interface GmailComposeIpcDeps extends GmailComposeOperations {
  db: () => Db | undefined;
}

export function createGmailComposeIpc(deps: GmailComposeIpcDeps) {
  const { service } = deps;
  /** The account and generation each composer opened on. */
  const opened = new Map<string, { accountId: string; generation: number }>();

  /** Runs one request; anything but a ComposeError leaves as the code it maps to. */
  const guarded = async <T>(what: string, run: () => T | Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ComposeError) throw err;
      const code = composeErrorCode(err);
      console.warn(`[compose] ${what} failed: ${describeComposeError(err, code)}`);
      throw new ComposeError(code);
    }
  };
  const refuse = (code: ComposeErrorCode): never => {
    throw new ComposeError(code);
  };
  /** A composer whose account changed since it opened is dropped, unwritten, and the request refused. */
  const fence = (composeId: string): void => {
    const at = opened.get(composeId);
    if (!at || deps.generation(at.accountId) === at.generation) return;
    forget(composeId);
    service.abandon(composeId);
    refuse('account-removed');
  };
  const forget = (composeId: string): void => {
    opened.delete(composeId);
  };
  deps.ended(forget);
  /** A write request: fenced first, then the service. */
  const write =
    <A extends unknown[], T>(what: string, run: (composeId: string, ...rest: A) => T | Promise<T>) =>
    (_e: unknown, composeId: string, ...rest: A): Promise<T> =>
      guarded(what, () => {
        fence(composeId);
        return run(composeId, ...rest);
      });

  return {
    composeOpen: (_e: unknown, target: ComposeTarget) =>
      guarded('open', async () => {
        const db = deps.db() ?? refuse('helper-unavailable');
        if (target.kind !== 'new' && target.kind !== 'resume') {
          const record = getSourceRecord(db, target.recordId);
          if (record && record.kind !== 'gmail') refuse('compose-not-allowed');
        }
        const session = await service.open(target);
        const generation = deps.generation(session.accountId);
        if (generation === undefined) {
          service.abandon(session.composeId);
          return refuse('account-removed');
        }
        opened.set(session.composeId, { accountId: session.accountId, generation });
        return session;
      }),
    composeSave: write('save', (composeId, fields: ComposeFields) => service.save(composeId, fields)),
    composeSend: write('send', (composeId) => service.send(composeId)),
    // Undo and abandon write nothing: they stop a timer or drop the composer, whatever its account.
    composeUndo: (_e: unknown, composeId: string) => guarded('undo', () => service.undo(composeId)),
    composeCheckSent: write('send check', (composeId) => service.checkSent(composeId)),
    composeKeepAsNew: write('keep as new draft', (composeId) => service.keepAsNewDraft(composeId)),
    composeAbandon: (_e: unknown, composeId: string) =>
      guarded('abandon', () => {
        forget(composeId);
        service.abandon(composeId);
      }),
    composeDiscard: write('discard', async (composeId) => {
      await service.discard(composeId);
      forget(composeId);
    }),
    composeClose: write('close', async (composeId, fields: ComposeFields) => {
      const result = await service.close(composeId, fields);
      if (result === 'closed') forget(composeId);
      return result;
    }),
    composePickAttachments: write('attach', (composeId) => service.pickAttachments(composeId)),
    composeRemoveAttachment: write('remove attachment', (composeId, attachmentId: string) =>
      service.removeAttachment(composeId, attachmentId),
    ),
    composeAccounts: () => guarded('accounts', () => service.accounts()),
    enableGmailSending: (_e: unknown, accountId: string) =>
      guarded('enable sending', async (): Promise<EnableSendingResult> => {
        const key = deps.gmailKey(accountId);
        if (key === undefined) return { allowed: false };
        // signIn.ts's rule: one Google consent at a time, and a busy one is reported, never queued.
        if (deps.runs.controller(SIGN_IN) || deps.signInPending()) return { allowed: false, busy: true };
        const abort = new AbortController();
        deps.runs.hold(SIGN_IN, abort);
        let granted: ReadonlySet<string>;
        try {
          ({ granted } = await deps.ensureScope(key, 'gmailCompose', abort.signal));
        } catch (err) {
          // Cancelled, declined, another account chosen or Google unreachable: sending stays as it was.
          const { className, frame } = errorOrigin(err);
          console.warn(`[compose] enable sending failed: consent-failed (${className} at ${frame})`);
          return { allowed: false };
        } finally {
          deps.runs.drop(SIGN_IN, abort);
        }
        deps.statusChanged();
        return { allowed: granted.has('gmail') && granted.has('gmailCompose') };
      }),
    composeQuitAnswer: (_e: unknown, answer: ComposeQuitAnswer) =>
      guarded('quit answer', () => deps.quitAnswer(answer)),
  };
}
