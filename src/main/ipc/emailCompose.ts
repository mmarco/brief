/** Strict, provider-neutral boundary for user-authored email. Provider IDs, markup and paths never enter these requests. */
import type {
  ComposeAccount,
  ComposeAttachmentPick,
  ComposeCloseResult,
  ComposeDiscardResult,
  ComposeFields,
  ComposeReplyPreview,
  ComposeReplyTarget,
  ComposeSession,
  ComposeTarget,
  EnableSendingResult,
} from '../../shared/web/emailCompose.js';
import type { ComposeQuitAnswer } from '../composeQuit.js';
import type { DomainHandlers } from './registry.js';

/** Main's sole write owner supplies these operations; this module only handles validated window requests. */
export interface EmailComposeIpcDeps {
  open(target: ComposeTarget): Promise<ComposeSession>;
  /** The reply box's recipients before a draft; no session, draft, provider request or body read. */
  previewReply(target: ComposeReplyTarget): Promise<ComposeReplyPreview>;
  save(id: string, expectedRevision: number, fields: ComposeFields): Promise<ComposeSession>;
  flush(id: string): Promise<ComposeSession>;
  send(id: string, expectedRevision: number): Promise<ComposeSession>;
  undo(id: string): Promise<ComposeSession>;
  /** Reads exact held outcome evidence; never dispatches. */
  checkSent(id: string): Promise<ComposeSession>;
  resolveConflict(
    id: string,
    choice: 'load-provider' | 'keep-separate',
    expectedRevision: number,
  ): Promise<ComposeSession>;
  /** The lossy-draft choice (REV-08, D5); Continue in the provider's app writes nothing and is not a request. */
  resolveImport(id: string, choice: 'convert' | 'separate', expectedRevision: number): Promise<ComposeSession>;
  cloneFrom(id: string, expectedRevision: number, accountId: string): Promise<ComposeSession>;
  close(id: string): Promise<ComposeCloseResult>;
  discard(id: string): Promise<ComposeDiscardResult>;
  abandon(id: string): Promise<void>;
  pickAttachments(id: string, expectedRevision: number): Promise<ComposeAttachmentPick>;
  removeAttachment(id: string, expectedRevision: number, attachmentId: string): Promise<ComposeSession>;
  accounts(): Promise<ComposeAccount[]>;
  enableMailSending(accountId: string): Promise<EnableSendingResult>;
  quitAnswer(answer: ComposeQuitAnswer): void;
}

/** Error messages crossing IPC are fixed codes, never provider text or message content. */
const ERROR_CODES = new Set([
  'account-removed',
  'attachments-invalid',
  'attachments-too-large',
  'body-required',
  'compose-not-allowed',
  'compose-unavailable',
  'conflict',
  'draft-gone',
  'email-compose-account-changed',
  'email-compose-cancelled',
  'email-compose-draft-gone',
  'email-compose-draft-parent',
  'email-compose-file-unavailable',
  'email-compose-formatting-unavailable',
  'email-compose-from-fixed',
  'email-compose-import-choice-held',
  'email-compose-import-unbound',
  'email-compose-invalid-fields',
  'email-compose-invalid-revision',
  'email-compose-local-save-failed',
  'email-compose-no-import-choice',
  'email-compose-no-uncertain-attempt',
  'email-compose-not-provider-saved',
  'email-compose-operation-held',
  'email-compose-quitting',
  'email-compose-send-held',
  'email-compose-session-limit',
  'email-compose-stale-draft',
  'email-compose-stopped',
  'email-compose-unavailable',
  'helper-unavailable',
  'invalid-address',
  'outcome-unknown',
  'reconnect-needed',
  'revision-conflict',
  'subject-required',
  'unsupported-markdown',
]);

export function createEmailComposeIpc(deps: EmailComposeIpcDeps) {
  const guarded = async <T>(action: string, run: () => Promise<T> | T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const raw = error instanceof Error ? error.message : '';
      const code = ERROR_CODES.has(raw) ? raw : 'compose-unavailable';
      console.warn(`[email-compose] ${action} failed: ${code}`);
      throw new Error(code);
    }
  };

  return {
    composeOpen: (_e, target) => guarded('open', () => deps.open(target)),
    composeReplyPreview: (_e, target) => guarded('reply preview', () => deps.previewReply(target)),
    composeSave: (_e, id, revision, fields) => guarded('save', () => deps.save(id, revision, fields)),
    composeFlush: (_e, id) => guarded('flush', () => deps.flush(id)),
    composeSend: (_e, id, revision) => guarded('send', () => deps.send(id, revision)),
    composeUndo: (_e, id) => guarded('undo', () => deps.undo(id)),
    composeCheckSent: (_e, id) => guarded('check sent', () => deps.checkSent(id)),
    composeResolveConflict: (_e, id, choice, revision) =>
      guarded('resolve conflict', () => deps.resolveConflict(id, choice, revision)),
    composeResolveImport: (_e, id, choice, revision) =>
      guarded('import choice', () => deps.resolveImport(id, choice, revision)),
    composeCloneFrom: (_e, id, revision, accountId) =>
      guarded('clone from', () => deps.cloneFrom(id, revision, accountId)),
    composeAbandon: (_e, id) => guarded('abandon', () => deps.abandon(id)),
    composeDiscard: (_e, id) => guarded('discard', () => deps.discard(id)),
    composeClose: (_e, id) => guarded('close', () => deps.close(id)),
    composePickAttachments: (_e, id, revision) => guarded('attach', () => deps.pickAttachments(id, revision)),
    composeRemoveAttachment: (_e, id, revision, attachmentId) =>
      guarded('remove attachment', () => deps.removeAttachment(id, revision, attachmentId)),
    composeAccounts: () => guarded('accounts', () => deps.accounts()),
    enableMailSending: (_e, accountId) => guarded('enable sending', () => deps.enableMailSending(accountId)),
    composeQuitAnswer: (_e, answer) => guarded('quit answer', () => deps.quitAnswer(answer)),
  } satisfies DomainHandlers;
}
