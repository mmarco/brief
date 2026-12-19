import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import {
  createEmailDraft,
  discardPrivateEmailDraft,
  findEmailDraftByOrigin,
  findEmailDraftByGmailOriginDraftId,
  findEmailPreparation,
  readEmailDraft,
  rekeyEmailDraftGmailOrigin,
  requireEmailAccount,
  saveEmailDraft,
  saveEmailDraftAfterKeepFence,
  setEmailDraftOriginSnapshot,
  untouchedNewEmailDraft,
} from '../../db/email-compose/drafts';
import { readEmailRevision, recordProviderRevision } from '../../db/email-compose/revisions';
import {
  EMAIL_SEND_QUIT_REFUSAL,
  emailAttemptNotSentCode,
  heldEmailAttemptForDraft,
  latestEmailAttemptForDraft,
} from '../../db/email-compose/attempts';
import { beginEmailOperation, finishEmailOperation, heldEmailOperation } from '../../db/email-compose/operations';
import { privateSnapshot, type PrivateEmailDraft, type PrivateProviderSnapshot } from '../../db/email-compose/types';
import {
  EMAIL_BODY_MAX_CHARACTERS,
  EMAIL_HEADER_MAX_CHARACTERS,
  parseAddressList,
  type ComposeAttachment,
  type ComposeFields,
  type ComposeReplyPreview,
  type ComposeReplyTarget,
  type ComposeSession,
  type ComposeState,
  type ComposeStatus,
  type ComposeTarget,
} from '../../shared/web/emailCompose';
import {
  validateProviderBinding,
  type ComposeAccountFence,
  type EmailComposeProvider,
  type ProviderDraftSnapshot,
  type ProviderDraftBinding,
  type RenderedEmail,
} from '../../shared/node/emailComposeProvider';
import { ComposeSaveQueue } from './save';
import { readEmailImportIssues, setEmailImportIssues } from '../../db/email-compose/importIssues';
import { heldReplyParent } from '../../db/email-compose/replyParent';

export class UnsupportedEmailMarkupError extends Error {
  constructor(readonly reasons: string[]) {
    super('email-compose-unsupported-markup');
  }
}
function assertBinding(owner: ComposeAccountFence, binding: ProviderDraftSnapshot['binding']): void {
  const validation = validateProviderBinding(owner, binding);
  if (!validation.ok) throw new Error(validation.code);
}

export interface ComposeAccountContext extends ComposeAccountFence {
  address: string;
  ownAddresses: readonly string[];
}
export interface ResolvedComposeTarget {
  account: ComposeAccountContext;
  kind: PrivateEmailDraft['kind'];
  /** Used when reopening a legacy provider-backed preparation through its original target. */
  savePolicy?: PrivateEmailDraft['savePolicy'];
  fields: ComposeFields;
  parentRecordId?: string;
  existingId?: string;
  snapshot?: ProviderDraftSnapshot;
  lossyFeatures?: string[];
  replyParentRecordId?: string;
}
export interface EmailComposeDeps {
  db(): Db;
  account(accountId: string): Promise<ComposeAccountContext>;
  resolveTarget(target: Exclude<ComposeTarget, { kind: 'resume' }>): Promise<ResolvedComposeTarget>;
  /** Reads the currently held provider draft identity only when a source record ID missed its local copy. */
  resolveDraftOriginBinding?(
    recordId: string,
    account: ComposeAccountContext,
    signal: AbortSignal,
  ): Promise<ProviderDraftBinding>;
  /** The reply box's recipients before a draft: held data only, no compose grant, body read or provider. */
  previewReply?(target: ComposeReplyTarget): Promise<{ account: ComposeAccountContext; preview: ComposeReplyPreview }>;
  initializeDraft?(
    draft: PrivateEmailDraft,
    target: ResolvedComposeTarget,
    signal: AbortSignal,
  ): Promise<{
    fields?: ComposeFields;
    snapshot?: ProviderDraftSnapshot;
    lossyFeatures?: string[];
    replyParentRecordId?: string;
  } | void>;
  provider(account: ComposeAccountContext, draft?: PrivateEmailDraft): EmailComposeProvider;
  render(draft: PrivateEmailDraft): Promise<RenderedEmail>;
  importDraft(snapshot: ProviderDraftSnapshot): Promise<{ fields: ComposeFields; lossyFeatures: string[] }>;
  attachments?(draftId: string): ComposeAttachment[];
  cloneFiles?(from: PrivateEmailDraft, to: PrivateEmailDraft): Promise<void>;
  /** Release files staged by an initializer that did not produce an open session. */
  cleanupDraft?(draft: PrivateEmailDraft): Promise<void>;
  /** Called inside the same transaction as a revision-bound provider import. */
  adoptProviderSnapshot?(draft: PrivateEmailDraft, snapshot: ProviderDraftSnapshot): void;
  emit(event: ComposeStatus): void;
  now(): number;
  holdReads?(accountId: string, untilMs: number): void;
}
type SaveVersion = { revision: number; fields: ComposeFields };
type Opening = { controller: AbortController; accountId: string | null; promise: Promise<ComposeSession> | null };
type HeldSession = {
  draft: PrivateEmailDraft;
  account: ComposeAccountContext;
  target: ComposeTarget;
  localSavedRevision: number;
  acknowledged: PrivateProviderSnapshot | null;
  state: ComposeState;
  operationId: string;
  queue: ComposeSaveQueue<SaveVersion>;
  localTimer: ReturnType<typeof setTimeout> | null;
  localFlight: Promise<void> | null;
  controller: AbortController;
  closed: boolean;
  importBlocked: boolean;
  /** The provider version inspected when the import was found lossy; Convert replaces only this version. */
  importSnapshot: PrivateProviderSnapshot | null;
  importChoice: { choice: 'convert' | 'separate'; promise: Promise<ComposeSession> } | null;
  preparingFiles: boolean;
  fileFlight: Promise<void> | null;
  usedAt: number;
};
const frozen = (state: ComposeState) =>
  ['conflict', 'draft-gone', 'unknown', 'unsupported', 'sending', 'accepted', 'sent'].includes(state.state);
const copyFields = (fields: ComposeFields): ComposeFields => ({
  to: fields.to,
  cc: fields.cc,
  bcc: fields.bcc,
  subject: fields.subject,
  markdown: fields.markdown,
});
function checkFields(fields: ComposeFields): void {
  for (const key of ['to', 'cc', 'bcc', 'subject', 'markdown'] as const) {
    if (
      typeof fields[key] !== 'string' ||
      fields[key].length > (key === 'markdown' ? EMAIL_BODY_MAX_CHARACTERS : EMAIL_HEADER_MAX_CHARACTERS)
    )
      throw new Error('email-compose-invalid-fields');
  }
  if (/[\r\n]/.test(fields.subject)) throw new Error('email-compose-invalid-fields');
}
/** Semantic comparison permits provider HTML normalization, but binds every recipient/file/thread fact. */
export function sameProviderVersion(
  a: PrivateProviderSnapshot | ProviderDraftSnapshot,
  b: PrivateProviderSnapshot | ProviderDraftSnapshot,
): boolean {
  const comparable = (snapshot: PrivateProviderSnapshot | ProviderDraftSnapshot) => ({
    provider: snapshot.binding.provider,
    accountId: snapshot.binding.accountId,
    generation: snapshot.binding.generation,
    token: snapshot.revision.token,
    fingerprint: snapshot.revision.semanticFingerprint,
    from: snapshot.message.from.toLowerCase(),
    to: snapshot.message.to.map((a) => a.toLowerCase()),
    cc: snapshot.message.cc.map((a) => a.toLowerCase()),
    bcc: snapshot.message.bcc.map((a) => a.toLowerCase()),
    subject: snapshot.message.subject,
    body: snapshot.message.semanticFingerprint,
    files: snapshot.message.files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
    thread: snapshot.message.thread,
  });
  return JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));
}
export function samePreparedMessage(
  provider: ComposeAccountFence['provider'],
  prepared: RenderedEmail | PrivateProviderSnapshot['message'],
  actual: ProviderDraftSnapshot['message'] | PrivateProviderSnapshot['message'],
): boolean {
  // gog's draft readback does not establish a file media type. The verified
  // private bytes, names, sizes and hashes still have to match in full.
  const comparable = (message: RenderedEmail | PrivateProviderSnapshot['message']) => ({
    from: message.from.toLowerCase(),
    to: message.to.map((address) => address.toLowerCase()),
    cc: message.cc.map((address) => address.toLowerCase()),
    bcc: message.bcc.map((address) => address.toLowerCase()),
    subject: message.subject,
    semanticFingerprint: message.semanticFingerprint,
    files: message.files.map(({ name, mimeType, size, sha256 }) => ({
      name,
      ...(provider === 'gmail' ? {} : { mimeType }),
      size,
      sha256,
    })),
    thread: message.thread,
  });
  return JSON.stringify(comparable(prepared)) === JSON.stringify(comparable(actual));
}

export class EmailComposeService {
  private readonly sessions = new Map<string, HeldSession>();
  private readonly openings = new Map<string, Opening>();
  private readonly quiescedAccounts = new Set<string>();
  private stopping = false;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly heldAccounts = new Set<string>();
  constructor(private readonly deps: EmailComposeDeps) {}

  /**
   * Who a Reply, Reply all or Forward will start with (edit-email-recipients D4). It creates no session or draft and
   * makes no provider request; an account being removed refuses as an open does.
   */
  async previewReply(target: ComposeReplyTarget): Promise<ComposeReplyPreview> {
    if (this.stopping) throw new Error('email-compose-stopped');
    if (!this.deps.previewReply) throw new Error('email-compose-unavailable');
    const { account, preview } = await this.deps.previewReply(target);
    if (this.stopping || this.quiescedAccounts.has(account.accountId)) throw new Error('email-compose-account-changed');
    requireEmailAccount(this.deps.db(), account);
    return preview;
  }
  async open(target: ComposeTarget): Promise<ComposeSession> {
    if (this.stopping) throw new Error('email-compose-stopped');
    const key = JSON.stringify(target),
      underway = this.openings.get(key);
    if (underway?.promise) return underway.promise;
    const opening: Opening = {
      controller: new AbortController(),
      accountId: target.kind === 'new' ? target.accountId : null,
      promise: null,
    };
    this.openings.set(key, opening);
    opening.promise = this.openOnce(target, opening);
    try {
      return await opening.promise;
    } finally {
      if (this.openings.get(key) === opening) this.openings.delete(key);
    }
  }
  private async openOnce(target: ComposeTarget, opening: Opening): Promise<ComposeSession> {
    let draft: PrivateEmailDraft | null = null,
      account: ComposeAccountContext;
    let resolved: ResolvedComposeTarget | null = null;
    if (target.kind === 'resume') {
      const live = this.sessions.get(target.composeId);
      if (live && !live.closed) {
        this.touch(live);
        this.publish(live);
        return this.view(live, true);
      }
      draft = readEmailDraft(this.deps.db(), target.composeId);
      if (!draft || draft.state !== 'active') throw new Error('email-compose-draft-gone');
      account = await this.deps.account(draft.accountId);
    } else {
      resolved = await this.deps.resolveTarget(target);
      account = resolved.account;
      draft = resolved.existingId
        ? readEmailDraft(this.deps.db(), resolved.existingId)
        : target.kind === 'draft'
          ? findEmailDraftByOrigin(this.deps.db(), account.accountId, account.generation, target.recordId)
          : resolved.parentRecordId
            ? findEmailPreparation(this.deps.db(), account.accountId, resolved.kind, resolved.parentRecordId)
            : null;
      if (!draft && target.kind === 'draft' && this.deps.resolveDraftOriginBinding) {
        const binding = await this.deps.resolveDraftOriginBinding(target.recordId, account, opening.controller.signal);
        assertBinding(account, binding);
        if (binding.provider === 'gmail') {
          const existing = findEmailDraftByGmailOriginDraftId(
            this.deps.db(),
            account.accountId,
            account.generation,
            binding.draftId,
          );
          if (existing) {
            const read = await this.deps.provider(account, existing).readDraft(binding, opening.controller.signal);
            if (read.kind !== 'found') throw new Error(read.kind === 'gone' ? 'email-compose-draft-gone' : read.code);
            assertBinding(account, read.snapshot.binding);
            if (
              read.snapshot.binding.provider !== 'gmail' ||
              read.snapshot.binding.draftId !== binding.draftId ||
              read.snapshot.binding.messageId !== binding.messageId
            )
              throw new Error('email-compose-origin-changed');
            draft = await this.write(() =>
              rekeyEmailDraftGmailOrigin(
                this.deps.db(),
                existing.id,
                target.recordId,
                read.snapshot.binding as Extract<ProviderDraftBinding, { provider: 'gmail' }>,
              ),
            );
          }
        }
      }
    }
    opening.accountId = account.accountId;
    const ensureOpening = () => {
      if (this.stopping || opening.controller.signal.aborted || this.quiescedAccounts.has(account.accountId))
        throw new Error('email-compose-account-changed');
      requireEmailAccount(this.deps.db(), account);
    };
    ensureOpening();
    // A new message with nothing to fill opens the account's untouched new message again, so a visit to New message
    // does not leave a draft row behind. One that another composer holds stays with that composer.
    if (
      !draft &&
      resolved?.kind === 'new' &&
      !resolved.parentRecordId &&
      Object.values(resolved.fields).every((value) => !String(value ?? '').trim())
    ) {
      const untouched = untouchedNewEmailDraft(this.deps.db(), account.accountId, account.generation);
      if (untouched && !this.sessions.has(untouched.id)) draft = untouched;
    }
    if (
      target.kind === 'draft' &&
      draft?.savePolicy === 'local' &&
      !draft.originSnapshot &&
      !heldEmailAttemptForDraft(this.deps.db(), draft.id) &&
      !heldEmailOperation(this.deps.db(), draft.id)
    ) {
      const incomplete = draft;
      await this.write(() => discardPrivateEmailDraft(this.deps.db(), incomplete.id, this.deps.now()));
      await this.deps.cleanupDraft?.(incomplete).catch(() => {});
      draft = null;
    }
    if (
      draft &&
      (draft.accountId !== account.accountId ||
        draft.provider !== account.provider ||
        draft.generation !== account.generation)
    )
      throw new Error('email-compose-account-changed');
    const live = draft && this.sessions.get(draft.id);
    if (draft && live && !live.closed) {
      live.draft = {
        ...live.draft,
        originRecordId: draft.originRecordId,
        originBinding: draft.originBinding,
        parentRecordId: draft.parentRecordId,
      };
      this.touch(live);
      this.publish(live);
      return this.view(live, true);
    }
    if (this.sessions.size >= 20) throw new Error('email-compose-session-limit');
    const provider = this.deps.provider(account, draft ?? undefined),
      capabilities = provider.capabilities();
    const kind = draft?.kind ?? resolved!.kind;
    const allowed =
      kind === 'new'
        ? capabilities.newMessage
        : kind === 'reply'
          ? capabilities.reply
          : kind === 'reply-all'
            ? capabilities.replyAll
            : kind === 'forward'
              ? capabilities.forward
              : capabilities.editDraft;
    if (!allowed) throw new Error(capabilities.unavailableReason ?? 'email-compose-unavailable');
    if (!draft) {
      let input = resolved!;
      draft = await this.write(() =>
        createEmailDraft(this.deps.db(), {
          ...account,
          kind: input.kind,
          savePolicy: input.savePolicy ?? (input.kind === 'new' || input.kind === 'draft' ? 'local' : 'provider'),
          ...(input.kind === 'draft' && input.parentRecordId ? { originRecordId: input.parentRecordId } : {}),
          fields: input.fields,
          ...(input.parentRecordId ? { parentRecordId: input.parentRecordId } : {}),
          now: this.deps.now(),
        }),
      );
      try {
        ensureOpening();
        const initialized = await this.deps.initializeDraft?.(draft, input, opening.controller.signal);
        ensureOpening();
        if (initialized) {
          input = { ...input, ...initialized };
          resolved = input;
          if (
            initialized.fields &&
            JSON.stringify(copyFields(draft.fields)) !== JSON.stringify(copyFields(initialized.fields))
          ) {
            const held = draft;
            const result = await this.write(() =>
              saveEmailDraft(this.deps.db(), held.id, held.revision, initialized.fields!, this.deps.now()),
            );
            ensureOpening();
            if (result.kind !== 'saved') throw new Error('email-compose-stale-draft');
            draft = result.draft;
          }
        }
        if (input.lossyFeatures?.length)
          await this.write(() =>
            setEmailImportIssues(this.deps.db(), draft!.id, draft!.revision, input.lossyFeatures!),
          );
        ensureOpening();
        if (input.snapshot && draft.savePolicy === 'local')
          await this.write(() =>
            setEmailDraftOriginSnapshot(this.deps.db(), draft!.id, input.snapshot!, input.replyParentRecordId ?? null),
          );
        if (input.snapshot && draft.savePolicy === 'provider')
          await this.write(() =>
            recordProviderRevision(this.deps.db(), {
              draftId: draft!.id,
              operationId: randomUUID(),
              localRevision: draft!.revision,
              snapshot: input.snapshot!,
              stage: 'committed',
              now: this.deps.now(),
            }),
          );
        ensureOpening();
        draft = readEmailDraft(this.deps.db(), draft.id)!;
        ensureOpening();
      } catch (error) {
        const orphan = draft;
        let discarded = false;
        try {
          await this.write(() => discardPrivateEmailDraft(this.deps.db(), orphan.id, this.deps.now()));
          discarded = true;
        } catch {
          // A retention fence can forbid discard. Preserve the private draft and its files for recovery.
        }
        if (discarded) await this.deps.cleanupDraft?.(orphan).catch(() => {});
        throw error;
      }
    }
    ensureOpening();
    const operation = heldEmailOperation(this.deps.db(), draft.id);
    const acknowledged =
      draft.savePolicy === 'provider'
        ? (readEmailRevision(this.deps.db(), draft.id, draft.providerRevisionId)?.snapshot ?? operation?.result ?? null)
        : null;
    const importIssues = readEmailImportIssues(this.deps.db(), draft.id);
    const attempt = latestEmailAttemptForDraft(this.deps.db(), draft.id);
    const sendState: ComposeState | null =
      attempt?.localRevision === draft.revision
        ? attempt.state === 'prepared' || attempt.state === 'dispatching' || attempt.state === 'unknown'
          ? { state: 'unknown', operation: 'send' }
          : attempt.state === 'accepted'
            ? { state: 'accepted' }
            : attempt.state === 'sent-confirmed'
              ? { state: 'sent' }
              : attempt.state === 'not-sent'
                ? {
                    state: 'not-sent',
                    // A Send refused at quit says so again when the draft reopens (WS-08 final I3).
                    code:
                      emailAttemptNotSentCode(this.deps.db(), attempt.id) === EMAIL_SEND_QUIT_REFUSAL
                        ? EMAIL_SEND_QUIT_REFUSAL
                        : 'email-compose-not-sent',
                  }
                : null
        : null;
    const state: ComposeState =
      sendState ??
      (operation
        ? { state: 'unknown', operation: operation.kind }
        : importIssues.length
          ? { state: 'unsupported', reasons: importIssues }
          : draft.providerSavedRevision === draft.revision && draft.savePolicy === 'provider'
            ? { state: 'saved' }
            : { state: 'local' });
    const session: HeldSession = {
      draft,
      account,
      target,
      localSavedRevision: draft.revision,
      acknowledged,
      state,
      operationId: operation?.id ?? randomUUID(),
      localTimer: null,
      localFlight: null,
      controller: new AbortController(),
      closed: false,
      importBlocked: importIssues.length > 0,
      importSnapshot: importIssues.length > 0 ? (draft.originSnapshot ?? acknowledged) : null,
      importChoice: null,
      preparingFiles: false,
      fileFlight: null,
      usedAt: this.deps.now(),
      queue: new ComposeSaveQueue<SaveVersion>(
        (version) => this.saveProvider(session, version),
        () => {
          session.state = { state: 'save-failed', code: 'email-compose-unavailable' };
          this.publish(session);
        },
      ),
    };
    this.sessions.set(draft.id, session);
    this.touch(session);
    this.publish(session);
    return this.view(session, false);
  }
  session(id: string): ComposeSession | null {
    const session = this.sessions.get(id);
    return session && !session.closed ? this.view(session, true) : null;
  }
  async save(
    id: string,
    expectedRevision: number,
    fields: ComposeFields,
    forceRevision = false,
  ): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    checkFields(fields);
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    if (!forceRevision && JSON.stringify(session.draft.fields) === JSON.stringify(copyFields(fields)))
      return this.view(session, true);
    if (
      ['sending', 'accepted', 'sent'].includes(session.state.state) ||
      (session.state.state === 'unknown' && session.state.operation === 'send')
    )
      throw new Error('email-compose-send-held');
    if (!Number.isSafeInteger(expectedRevision + 1)) throw new Error('email-compose-invalid-revision');
    session.draft = {
      ...session.draft,
      fields: copyFields(fields),
      revision: expectedRevision + 1,
      updatedAt: this.deps.now(),
    };
    if (!frozen(session.state) || (session.state.state === 'unsupported' && !session.importBlocked)) {
      session.state = { state: 'local' };
      if (!session.preparingFiles) session.queue.resume();
    }
    if (session.localTimer) clearTimeout(session.localTimer);
    session.localTimer = setTimeout(() => {
      session.localTimer = null;
      void this.flushLocal(session).catch(() => {
        session.state = { state: 'save-failed', code: 'email-compose-local-save-failed' };
        this.publish(session);
      });
    }, 300);
    if (session.draft.savePolicy === 'provider' && !frozen(session.state) && !session.preparingFiles)
      session.queue.schedule(this.version(session));
    this.touch(session);
    this.publish(session);
    return this.view(session, true);
  }
  async filesChanged(id: string, expectedRevision: number): Promise<ComposeSession> {
    return this.save(id, expectedRevision, this.need(id).draft.fields, true);
  }
  /** Prepare bytes without changing the selected set; commit only against the held local revision. */
  async changeFiles(
    id: string,
    expectedRevision: number,
    prepare: (draft: PrivateEmailDraft) => Promise<(() => void) | null>,
  ): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    if (session.preparingFiles || frozen(session.state)) throw new Error('email-compose-preparation-held');
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    session.preparingFiles = true;
    let finishFlight!: () => void;
    session.fileFlight = new Promise<void>((resolve) => {
      finishFlight = resolve;
    });
    try {
      await session.queue.pause();
      this.authorize(session);
      if (frozen(session.state)) throw new Error('email-compose-preparation-held');
      await this.flushLocal(session);
      const commit = await prepare({ ...session.draft, fields: copyFields(session.draft.fields) });
      await this.flushLocal(session);
      this.authorize(session);
      if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
      if (commit) {
        const next = await this.write(() =>
          this.deps.db().transaction(() => {
            this.authorize(session);
            const live = readEmailDraft(this.deps.db(), id);
            if (!live || live.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
            commit();
            const saved = saveEmailDraft(this.deps.db(), id, expectedRevision, session.draft.fields, this.deps.now());
            if (saved.kind !== 'saved') throw new Error('email-compose-stale-draft');
            return saved.draft;
          })(),
        );
        session.draft = next;
        session.localSavedRevision = next.revision;
        session.state = { state: 'local' };
        this.publish(session);
      }
      return this.view(session, true);
    } finally {
      session.preparingFiles = false;
      session.fileFlight = null;
      finishFlight();
      if (!session.closed && !this.stopping && !frozen(session.state)) {
        session.queue.resume();
        if (session.draft.savePolicy === 'provider' && session.draft.providerSavedRevision !== session.draft.revision)
          session.queue.schedule(this.version(session));
      }
    }
  }
  async cloneFrom(id: string, expectedRevision: number, accountId: string): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    if (session.draft.kind !== 'new') throw new Error('email-compose-from-fixed');
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    if (
      ['sending', 'accepted', 'sent'].includes(session.state.state) ||
      (session.state.state === 'unknown' && session.state.operation === 'send')
    )
      throw new Error('email-compose-send-held');
    if (accountId === session.account.accountId) return this.view(session, true);
    const account = await this.deps.account(accountId);
    requireEmailAccount(this.deps.db(), account);
    if (!this.deps.provider(account).capabilities().newMessage) throw new Error('email-compose-unavailable');
    if ((this.deps.attachments?.(id).length ?? 0) && !this.deps.cloneFiles)
      throw new Error('email-compose-file-unavailable');
    await this.flush(id);
    this.authorize(session);
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    const next = await this.write(() =>
      createEmailDraft(this.deps.db(), {
        ...account,
        kind: 'new',
        fields: copyFields(session.draft.fields),
        now: this.deps.now(),
      }),
    );
    try {
      if (this.deps.attachments?.(id).length) await this.deps.cloneFiles!(session.draft, next);
    } catch (error) {
      await this.write(() => discardPrivateEmailDraft(this.deps.db(), next.id, this.deps.now()));
      throw error;
    }
    await this.end(session);
    return this.open({ kind: 'resume', composeId: next.id });
  }
  async prepareSend(id: string, expectedRevision: number): Promise<RenderedEmail | void> {
    const session = this.need(id);
    this.authorize(session);
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    await this.flush(id);
    await session.queue.pause();
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    // A save the provider refused because the account needs a sign-in sends nothing and offers Reconnect
    // (add-browser-session-sources, scenario "Send while sign-in is needed").
    if (session.state.state === 'save-failed' && session.state.code === 'reconnect-needed')
      throw new Error('reconnect-needed');
    // Only dispatch needs to wait for the account's page.
    // The dispatch reads the provider draft and compares it with the bound revision before it sends (owner decision
    // of 2026-12-08, add-browser-session-sources).
    if (
      session.draft.revision !== expectedRevision ||
      session.importBlocked ||
      (session.draft.savePolicy === 'provider' && session.state.state !== 'saved')
    )
      throw new Error('email-compose-not-provider-saved');
    this.authorize(session);
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    if (session.draft.savePolicy === 'local') {
      const message = await this.deps.render(session.draft);
      this.authorize(session);
      if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
      return message;
    }
  }
  setSendState(id: string, expectedRevision: number, state: ComposeState): void {
    const session = this.sessions.get(id);
    if (!session || session.closed || session.draft.revision !== expectedRevision) return;
    try {
      this.authorize(session);
    } catch {
      return;
    }
    session.state = state;
    if (state.state === 'saved' || state.state === 'not-sent') session.queue.resume();
    this.publish(session);
    this.reviewHolds();
  }
  async recheckOperation(id: string): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    await this.flushLocal(session);
    const operation = heldEmailOperation(this.deps.db(), id);
    if (!operation) return this.view(session, true);
    const binding = operation.candidate ?? session.acknowledged?.binding;
    if (!binding) return this.view(session, true);
    const result = await this.deps
      .provider(session.account, session.draft)
      .readDraft(binding, session.controller.signal);
    this.authorize(session);
    if (operation.kind === 'discard' && result.kind === 'gone') {
      await this.write(() => {
        finishEmailOperation(this.deps.db(), operation.id, 'settled', this.deps.now());
        discardPrivateEmailDraft(this.deps.db(), id, this.deps.now());
      });
      await this.end(session);
      return this.view(session, true);
    }
    if (result.kind !== 'found' || operation.kind !== 'save' || !operation.prepared) return this.view(session, true);
    assertBinding(session.account, result.snapshot.binding);
    if (!sameProviderVersion({ ...result.snapshot, message: operation.prepared }, result.snapshot)) {
      await this.observe(session, result.snapshot);
      await this.write(() =>
        finishEmailOperation(
          this.deps.db(),
          operation.id,
          'unknown',
          this.deps.now(),
          privateSnapshot(result.snapshot),
          result.snapshot.binding,
        ),
      );
      session.acknowledged = privateSnapshot(result.snapshot);
      session.state = { state: 'conflict' };
      this.publish(session);
      return this.view(session, true);
    }
    await this.write(() => {
      this.deps.db().transaction(() => {
        recordProviderRevision(this.deps.db(), {
          draftId: id,
          operationId: operation.id,
          localRevision: operation.localRevision,
          snapshot: result.snapshot,
          stage: 'committed',
          now: this.deps.now(),
        });
        finishEmailOperation(
          this.deps.db(),
          operation.id,
          'settled',
          this.deps.now(),
          privateSnapshot(result.snapshot),
          result.snapshot.binding,
        );
      })();
    });
    session.acknowledged = privateSnapshot(result.snapshot);
    session.draft.providerSavedRevision = operation.localRevision;
    session.draft.providerRevisionId = readEmailDraft(this.deps.db(), id)!.providerRevisionId;
    session.state = { state: session.draft.revision === operation.localRevision ? 'saved' : 'local' };
    session.queue.resume();
    this.publish(session);
    return this.view(session, true);
  }
  async flush(id: string): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    await this.flushLocal(session);
    if (session.draft.savePolicy === 'local') {
      if (session.localSavedRevision !== session.draft.revision) throw new Error('email-compose-local-save-failed');
      return this.view(session, true);
    }
    if (
      !session.preparingFiles &&
      !frozen(session.state) &&
      session.draft.providerSavedRevision !== session.draft.revision
    ) {
      session.queue.resume();
      session.queue.schedule(this.version(session));
    }
    await session.queue.flush();
    return this.view(session, true);
  }
  private async flushLocal(session: HeldSession): Promise<void> {
    if (session.localTimer) clearTimeout(session.localTimer);
    session.localTimer = null;
    const targetRevision = session.draft.revision;
    if (session.localFlight) await session.localFlight;
    if (session.localSavedRevision >= targetRevision) return;
    session.localFlight = (async () => {
      while (session.localSavedRevision < targetRevision) {
        const version = this.version(session),
          expected = session.localSavedRevision;
        let result: { kind: 'saved' | 'stale'; draft: PrivateEmailDraft };
        try {
          result = await this.write(() =>
            saveEmailDraft(
              this.deps.db(),
              session.draft.id,
              expected,
              version.fields,
              this.deps.now(),
              version.revision,
            ),
          );
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'email-compose-account-changed') throw error;
          result = await this.write(() =>
            saveEmailDraftAfterKeepFence(
              this.deps.db(),
              session.draft,
              expected,
              version.fields,
              this.deps.now(),
              version.revision,
            ),
          );
        }
        if (result.kind !== 'saved') throw new Error('email-compose-stale-draft');
        session.localSavedRevision = version.revision;
        this.publish(session);
      }
    })();
    try {
      await session.localFlight;
    } finally {
      session.localFlight = null;
    }
  }
  private async saveProvider(session: HeldSession, version: SaveVersion): Promise<boolean> {
    if (session.draft.savePolicy === 'local') return true;
    if (this.stopping || session.closed || frozen(session.state)) return false;
    this.authorize(session);
    await this.flushLocal(session);
    if (version.revision !== session.draft.revision) return true;
    if (!version.fields.markdown.trim() || (session.draft.kind === 'new' && !version.fields.subject.trim()))
      return true;
    if (
      ['to', 'cc', 'bcc'].some((key) => parseAddressList(version.fields[key as 'to' | 'cc' | 'bcc']).invalid.length > 0)
    ) {
      session.state = { state: 'save-failed', code: 'invalid-address' };
      this.publish(session);
      return false;
    }
    let message: RenderedEmail;
    try {
      message = await this.deps.render({
        ...session.draft,
        fields: copyFields(version.fields),
        revision: version.revision,
      });
    } catch (error) {
      session.state =
        error instanceof UnsupportedEmailMarkupError
          ? { state: 'unsupported', reasons: error.reasons }
          : { state: 'save-failed', code: 'email-compose-formatting-unavailable' };
      this.publish(session);
      return false;
    }
    if (this.stopping || session.closed || version.revision !== session.draft.revision)
      return !this.stopping && !session.closed;
    this.authorize(session);
    const provider = this.deps.provider(session.account, session.draft);
    if (!(await this.verifyCurrent(session, provider))) return false;
    this.authorize(session);
    if (version.revision !== session.draft.revision) return true;
    const operation = await this.write(() =>
      beginEmailOperation(this.deps.db(), session.draft.id, version.revision, 'save', this.deps.now(), message),
    );
    session.operationId = operation.id;
    session.state = { state: 'saving' };
    this.publish(session);
    let knownSnapshot: PrivateProviderSnapshot | undefined;
    try {
      const result = await provider.saveDraft(
        {
          ...session.account,
          logicalDraftId: session.draft.id,
          operationId: operation.id,
          localRevision: version.revision,
          binding: session.acknowledged?.binding ?? null,
          expectedRevision: session.acknowledged?.revision ?? null,
          message,
        },
        session.controller.signal,
      );
      if (result.kind === 'unknown') {
        await this.write(() =>
          finishEmailOperation(
            this.deps.db(),
            operation.id,
            'unknown',
            this.deps.now(),
            undefined,
            result.candidate ?? undefined,
          ),
        );
        session.state = { state: 'unknown', operation: 'save' };
        this.publish(session);
        return false;
      }
      if (result.kind === 'saved') {
        assertBinding(session.account, result.snapshot.binding);
        const snapshot = privateSnapshot(result.snapshot);
        knownSnapshot = snapshot;
        if (!samePreparedMessage(session.account.provider, message, result.snapshot.message)) {
          await this.write(() =>
            finishEmailOperation(this.deps.db(), operation.id, 'unknown', this.deps.now(), snapshot, snapshot.binding),
          );
          await this.observe(session, result.snapshot);
          session.acknowledged = snapshot;
          session.state = { state: 'conflict' };
          this.publish(session);
          return false;
        }
        await this.write(() => {
          this.authorize(session);
          this.deps.db().transaction(() => {
            recordProviderRevision(this.deps.db(), {
              draftId: session.draft.id,
              operationId: operation.id,
              localRevision: version.revision,
              snapshot,
              stage: 'committed',
              now: this.deps.now(),
            });
            finishEmailOperation(this.deps.db(), operation.id, 'settled', this.deps.now(), snapshot, snapshot.binding);
          })();
        });
        session.acknowledged = snapshot;
        session.draft.providerSavedRevision = version.revision;
        session.draft.providerRevisionId = readEmailDraft(this.deps.db(), session.draft.id)!.providerRevisionId;
        session.state = { state: version.revision === session.draft.revision ? 'saved' : 'local' };
        this.touch(session);
        this.publish(session);
        return true;
      }
      await this.write(() => finishEmailOperation(this.deps.db(), operation.id, 'settled', this.deps.now()));
      if (result.kind === 'conflict') {
        await this.observe(session, result.current);
        session.state = { state: 'conflict' };
      } else if (result.kind === 'gone') session.state = { state: 'draft-gone' };
      else session.state = { state: 'save-failed', code: result.code };
      this.publish(session);
      return false;
    } catch {
      await this.write(() =>
        finishEmailOperation(
          this.deps.db(),
          operation.id,
          'unknown',
          this.deps.now(),
          knownSnapshot,
          knownSnapshot?.binding,
        ),
      );
      session.state = { state: 'unknown', operation: 'save' };
      this.publish(session);
      return false;
    }
  }
  private async verifyCurrent(session: HeldSession, provider: EmailComposeProvider): Promise<boolean> {
    if (!session.acknowledged) return true;
    const result = await provider.readDraft(session.acknowledged.binding, session.controller.signal);
    if (result.kind === 'found') {
      assertBinding(session.account, result.snapshot.binding);
      if (sameProviderVersion(session.acknowledged, result.snapshot)) return true;
      await this.observe(session, result.snapshot);
      session.state = { state: 'conflict' };
    } else if (result.kind === 'gone') session.state = { state: 'draft-gone' };
    else session.state = { state: 'save-failed', code: result.code };
    this.publish(session);
    return false;
  }
  private async observe(session: HeldSession, snapshot: ProviderDraftSnapshot | null): Promise<void> {
    if (!snapshot) return;
    assertBinding(session.account, snapshot.binding);
    await this.write(() =>
      recordProviderRevision(this.deps.db(), {
        draftId: session.draft.id,
        localRevision: session.localSavedRevision,
        operationId: `observed-${randomUUID()}`,
        snapshot,
        stage: 'prepared',
        now: this.deps.now(),
      }),
    );
  }
  async resolveConflict(
    id: string,
    choice: 'load-provider' | 'keep-separate',
    expectedRevision: number,
  ): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    await this.flushLocal(session);
    if (choice === 'keep-separate') return this.copyToSeparate(session, { kind: 'new' });
    if (!session.acknowledged) throw new Error('email-compose-draft-gone');
    const result = await this.deps
      .provider(session.account, session.draft)
      .readDraft(session.acknowledged.binding, session.controller.signal);
    if (result.kind !== 'found') throw new Error(result.kind === 'gone' ? 'email-compose-draft-gone' : result.code);
    assertBinding(session.account, result.snapshot.binding);
    const imported = await this.deps.importDraft(result.snapshot);
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    if (imported.lossyFeatures.length) {
      await this.observe(session, result.snapshot);
      await this.write(() => setEmailImportIssues(this.deps.db(), id, session.draft.revision, imported.lossyFeatures));
      session.importBlocked = true;
      session.importSnapshot = privateSnapshot(result.snapshot);
      session.state = { state: 'unsupported', reasons: imported.lossyFeatures };
      this.publish(session);
      return this.view(session, true);
    }
    checkFields(imported.fields);
    const adopted = await this.write(() =>
      this.deps.db().transaction(() => {
        this.authorize(session);
        if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
        const saved = saveEmailDraft(
          this.deps.db(),
          id,
          expectedRevision,
          copyFields(imported.fields),
          this.deps.now(),
        );
        if (saved.kind !== 'saved') throw new Error('email-compose-stale-draft');
        this.deps.adoptProviderSnapshot?.(saved.draft, result.snapshot);
        recordProviderRevision(this.deps.db(), {
          draftId: id,
          operationId: randomUUID(),
          localRevision: saved.draft.revision,
          snapshot: result.snapshot,
          stage: 'committed',
          now: this.deps.now(),
        });
        const operation = heldEmailOperation(this.deps.db(), id);
        if (operation)
          finishEmailOperation(
            this.deps.db(),
            operation.id,
            'settled',
            this.deps.now(),
            privateSnapshot(result.snapshot),
            result.snapshot.binding,
          );
        setEmailImportIssues(this.deps.db(), id, saved.draft.revision, []);
        return readEmailDraft(this.deps.db(), id)!;
      })(),
    );
    session.draft = adopted;
    session.localSavedRevision = adopted.revision;
    session.acknowledged = privateSnapshot(result.snapshot);
    session.draft.providerSavedRevision = session.draft.revision;
    session.importBlocked = false;
    session.state = { state: 'saved' };
    session.queue.resume();
    this.publish(session);
    return this.view(session, true);
  }
  /**
   * The explicit choice for a provider draft whose formatting cannot round-trip (REV-08, D5). Until it is made, edits
   * stay private and nothing is written to the provider.
   */
  async resolveImport(id: string, choice: 'convert' | 'separate', expectedRevision: number): Promise<ComposeSession> {
    const session = this.need(id);
    this.authorize(session);
    if (session.importChoice) {
      if (session.importChoice.choice === choice) return session.importChoice.promise;
      throw new Error('email-compose-import-choice-held');
    }
    if (!session.importBlocked) {
      // A repeated Convert after the choice took effect changes nothing.
      if (choice === 'convert') return this.view(session, true);
      throw new Error('email-compose-no-import-choice');
    }
    if (session.draft.revision !== expectedRevision) throw new Error('email-compose-stale-draft');
    // Uncertain provider work is rechecked, never joined by another provider save.
    if (choice === 'convert' && session.state.state === 'unknown') throw new Error('email-compose-operation-held');
    const flight = choice === 'convert' ? this.convertImport(session) : this.separateImport(session);
    session.importChoice = { choice, promise: flight };
    try {
      return await flight;
    } finally {
      session.importChoice = null;
    }
  }
  private async convertImport(session: HeldSession, allowUnthreaded = false): Promise<ComposeSession> {
    const id = session.draft.id;
    await this.flushLocal(session);
    this.authorize(session);
    if (session.draft.savePolicy === 'local') {
      if (
        !allowUnthreaded &&
        session.state.state === 'unsupported' &&
        session.state.reasons.includes('reply-threading')
      )
        throw new Error('email-compose-reply-thread-unavailable');
      await this.write(() => setEmailImportIssues(this.deps.db(), id, session.draft.revision, []));
      session.importSnapshot = null;
      session.importBlocked = false;
      session.state = { state: 'local' };
      this.publish(session);
      return this.view(session, true);
    }
    const inspected = session.importSnapshot;
    if (!inspected) throw new Error('email-compose-import-unbound');
    const result = await this.deps
      .provider(session.account, session.draft)
      .readDraft(inspected.binding, session.controller.signal);
    this.authorize(session);
    if (result.kind === 'gone') {
      session.state = { state: 'draft-gone' };
      this.publish(session);
      return this.view(session, true);
    }
    if (result.kind !== 'found') throw new Error(result.code);
    assertBinding(session.account, result.snapshot.binding);
    if (!sameProviderVersion(inspected, result.snapshot)) {
      await this.observe(session, result.snapshot);
      session.state = { state: 'conflict' };
      this.publish(session);
      return this.view(session, true);
    }
    await this.flushLocal(session);
    // The provider still holds the inspected version, not Brief's: advance the private revision with the issues cleared
    // so a restart before the first provider save reads as unsaved, never as saved.
    const converted = await this.write(() =>
      this.deps.db().transaction(() => {
        this.authorize(session);
        const live = readEmailDraft(this.deps.db(), id);
        if (!live || live.revision !== session.draft.revision) throw new Error('email-compose-stale-draft');
        const saved = saveEmailDraft(this.deps.db(), id, live.revision, copyFields(live.fields), this.deps.now());
        if (saved.kind !== 'saved') throw new Error('email-compose-stale-draft');
        setEmailImportIssues(this.deps.db(), id, saved.draft.revision, []);
        return saved.draft;
      })(),
    );
    session.draft = converted;
    session.localSavedRevision = converted.revision;
    session.acknowledged = privateSnapshot(result.snapshot);
    session.importSnapshot = null;
    session.importBlocked = false;
    session.state = { state: 'local' };
    if (!session.preparingFiles) {
      session.queue.resume();
      session.queue.schedule(this.version(session));
    }
    this.touch(session);
    this.publish(session);
    return this.view(session, true);
  }
  /**
   * A new private draft on the same account; the original is untouched. A reply, reply-all or forward keeps its target.
   * An imported provider draft (kind 'draft') replies to the one held message its own In-Reply-To names, or else is a
   * new message the composer says will not be threaded; no other message is ever chosen as its parent.
   */
  private async separateImport(session: HeldSession): Promise<ComposeSession> {
    if (session.draft.savePolicy === 'local') {
      const copy = await this.convertImport(session, true);
      return session.draft.originSnapshot?.message.inReplyTo?.trim() && !session.draft.replyParentRecordId
        ? { ...copy, unthreadedCopy: true }
        : copy;
    }
    await this.flushLocal(session);
    this.authorize(session);
    const { kind, parentRecordId } = session.draft;
    if (kind !== 'draft') return this.copyToSeparate(session, { kind, ...(parentRecordId ? { parentRecordId } : {}) });
    const inReplyTo = session.importSnapshot?.message.inReplyTo ?? null;
    const parent = heldReplyParent(this.deps.db(), parentRecordId, inReplyTo);
    if (parent) return this.copyToSeparate(session, { kind: 'reply', parentRecordId: parent });
    const copy = await this.copyToSeparate(session, { kind: 'new' });
    return inReplyTo?.trim() ? { ...copy, unthreadedCopy: true } : copy;
  }
  /** The one separate-copy flow: Keep separate (always `new`) and a lossy imported draft's separate copy. */
  private async copyToSeparate(
    session: HeldSession,
    target: Pick<PrivateEmailDraft, 'kind'> & { parentRecordId?: string },
  ): Promise<ComposeSession> {
    const id = session.draft.id;
    if ((this.deps.attachments?.(id).length ?? 0) && !this.deps.cloneFiles)
      throw new Error('email-compose-file-unavailable');
    const next = await this.write(() =>
      createEmailDraft(this.deps.db(), {
        ...session.account,
        ...target,
        fields: copyFields(session.draft.fields),
        now: this.deps.now(),
      }),
    );
    try {
      if ((this.deps.attachments?.(id).length ?? 0) > 0) await this.deps.cloneFiles!(session.draft, next);
    } catch (error) {
      await this.write(() => discardPrivateEmailDraft(this.deps.db(), next.id, this.deps.now()));
      throw error;
    }
    await this.end(session);
    const opened = await this.open({ kind: 'resume', composeId: next.id });
    const separate = this.need(next.id);
    if (
      !separate.preparingFiles &&
      !frozen(separate.state) &&
      separate.draft.providerSavedRevision !== separate.draft.revision
    )
      separate.queue.schedule(this.version(separate));
    return opened;
  }
  async discard(id: string): Promise<{ kind: 'discarded' | 'conflict' | 'unknown' | 'unavailable' }> {
    const session = this.need(id);
    this.authorize(session);
    const assertNoSend = () => {
      if (heldEmailAttemptForDraft(this.deps.db(), id)) throw new Error('email-compose-send-held');
    };
    assertNoSend();
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    await this.flushLocal(session);
    assertNoSend();
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    if (session.state.state === 'conflict' || session.importBlocked) return { kind: 'conflict' };
    if (heldEmailOperation(this.deps.db(), id)) return { kind: 'unknown' };
    await session.queue.pause();
    assertNoSend();
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    const provider =
      session.draft.savePolicy === 'provider' ? this.deps.provider(session.account, session.draft) : null;
    if (provider && !(await this.verifyCurrent(session, provider)))
      return { kind: this.status(session).state === 'conflict' ? 'conflict' : 'unavailable' };
    assertNoSend();
    if (session.acknowledged && session.draft.savePolicy === 'provider') {
      const operation = await this.write(() =>
        beginEmailOperation(this.deps.db(), id, session.localSavedRevision, 'discard', this.deps.now()),
      );
      session.operationId = operation.id;
      try {
        const result = await provider!.discardDraft(
          {
            ...session.account,
            logicalDraftId: id,
            operationId: operation.id,
            localRevision: session.localSavedRevision,
            binding: session.acknowledged.binding,
            expectedRevision: session.acknowledged.revision,
          },
          session.controller.signal,
        );
        await this.write(() => {
          const db = this.deps.db();
          db.transaction(() => {
            finishEmailOperation(db, operation.id, result.kind === 'unknown' ? 'unknown' : 'settled', this.deps.now());
            if (result.kind === 'discarded') discardPrivateEmailDraft(db, id, this.deps.now());
          })();
        });
        if (result.kind !== 'discarded') {
          if (result.kind === 'conflict') {
            await this.observe(session, result.current);
            session.state = { state: 'conflict' };
          } else
            session.state =
              result.kind === 'unknown'
                ? { state: 'unknown', operation: 'discard' }
                : { state: 'save-failed', code: result.code };
          this.publish(session);
          return {
            kind: result.kind === 'conflict' ? 'conflict' : result.kind === 'unknown' ? 'unknown' : 'unavailable',
          };
        }
      } catch {
        await this.write(() => finishEmailOperation(this.deps.db(), operation.id, 'unknown', this.deps.now()));
        session.state = { state: 'unknown', operation: 'discard' };
        this.publish(session);
        return { kind: 'unknown' };
      }
    }
    if (!session.acknowledged || session.draft.savePolicy === 'local')
      await this.write(() => discardPrivateEmailDraft(this.deps.db(), id, this.deps.now()));
    await this.end(session);
    return { kind: 'discarded' };
  }
  async close(
    id: string,
  ): Promise<{ kind: 'closed' | 'unsaved'; localSavedRevision: number; providerSavedRevision: number | null }> {
    const session = this.need(id);
    if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    try {
      await this.flush(id);
      if (session.preparingFiles) throw new Error('email-compose-preparation-held');
    } catch {
      return {
        kind: 'unsaved',
        localSavedRevision: session.localSavedRevision,
        providerSavedRevision: session.draft.providerSavedRevision,
      };
    }
    const kind = frozen(session.state) || session.state.state === 'save-failed' ? 'unsaved' : 'closed';
    const result = {
      kind: kind as 'closed' | 'unsaved',
      localSavedRevision: session.localSavedRevision,
      providerSavedRevision: session.draft.providerSavedRevision,
    };
    if (kind === 'closed') await this.end(session);
    return result;
  }
  /** Release UI ownership without scheduling another provider effect. */
  async abandon(id: string): Promise<void> {
    const session = this.need(id);
    session.closed = true;
    session.controller.abort();
    if (session.localTimer) clearTimeout(session.localTimer);
    session.localTimer = null;
    await session.fileFlight;
    await this.flushLocal(session).catch(() => {});
    await session.queue.stop();
    this.sessions.delete(id);
    this.reviewHolds();
  }
  async stop(): Promise<void> {
    this.stopping = true;
    for (const opening of this.openings.values()) opening.controller.abort();
    const sessions = [...this.sessions.values()];
    for (const session of sessions) session.controller.abort();
    await Promise.allSettled(sessions.map((session) => session.fileFlight));
    await Promise.allSettled(sessions.map((session) => this.flushLocal(session)));
    await Promise.allSettled(sessions.map((session) => session.queue.stop()));
    await Promise.allSettled([...this.openings.values()].map((opening) => opening.promise));
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    for (const account of this.heldAccounts) this.deps.holdReads?.(account, 0);
    this.heldAccounts.clear();
    this.sessions.clear();
  }
  /** Fence one account, abort its owned effects, and wait for file preparations and save queues. */
  async quiesceAccount(accountId: string): Promise<void> {
    this.quiescedAccounts.add(accountId);
    for (const opening of this.openings.values()) if (opening.accountId === accountId) opening.controller.abort();
    const sessions = [...this.sessions.values()].filter((session) => session.account.accountId === accountId);
    for (const session of sessions) session.controller.abort();
    await Promise.allSettled(sessions.map((session) => session.fileFlight));
    await Promise.allSettled(sessions.map((session) => this.flushLocal(session)));
    await Promise.allSettled(sessions.map((session) => session.queue.stop()));
    await Promise.allSettled([...this.openings.values()].map((opening) => opening.promise));
    for (const session of sessions) {
      if (session.localTimer) clearTimeout(session.localTimer);
      session.localTimer = null;
      session.closed = true;
      this.sessions.delete(session.draft.id);
    }
    this.reviewHolds();
  }
  private async end(session: HeldSession): Promise<void> {
    if (session.localTimer) clearTimeout(session.localTimer);
    session.localTimer = null;
    session.closed = true;
    await session.queue.stop();
    this.sessions.delete(session.draft.id);
    session.state = { state: 'closed' };
    this.publish(session);
    this.reviewHolds();
  }
  private need(id: string): HeldSession {
    if (this.stopping) throw new Error('email-compose-stopped');
    const session = this.sessions.get(id);
    if (!session || session.closed) throw new Error('email-compose-draft-gone');
    return session;
  }
  private authorize(session: HeldSession): void {
    if (this.stopping || session.closed || this.quiescedAccounts.has(session.account.accountId))
      throw new Error('email-compose-account-changed');
    requireEmailAccount(this.deps.db(), session.account);
  }
  private version(session: HeldSession): SaveVersion {
    return { revision: session.draft.revision, fields: copyFields(session.draft.fields) };
  }
  private async write<T>(fn: () => T): Promise<T> {
    return writeWithoutHolding(this.deps.db(), fn);
  }
  private status(session: HeldSession): ComposeStatus {
    return {
      ...session.state,
      composeId: session.draft.id,
      revision: session.draft.revision,
      localSavedRevision: session.localSavedRevision,
      providerSavedRevision: session.draft.providerSavedRevision,
      operationId: session.operationId,
      ...(session.importBlocked ? { importBlocked: true as const } : {}),
    };
  }
  private view(session: HeldSession, reused: boolean): ComposeSession {
    return {
      composeId: session.draft.id,
      kind: session.draft.kind,
      savePolicy: session.draft.savePolicy,
      accountId: session.account.accountId,
      provider: session.account.provider,
      from: session.account.address,
      target: session.target,
      fields: copyFields(session.draft.fields),
      revision: session.draft.revision,
      localSavedRevision: session.localSavedRevision,
      providerSavedRevision: session.draft.providerSavedRevision,
      capabilities: this.deps.provider(session.account, session.draft).capabilities(),
      attachments: this.deps.attachments?.(session.draft.id) ?? [],
      status: this.status(session),
      reused,
      ...(session.draft.savePolicy === 'local' &&
      !session.importBlocked &&
      session.draft.kind === 'draft' &&
      !session.draft.replyParentRecordId &&
      session.draft.originSnapshot?.message.inReplyTo?.trim()
        ? { unthreadedCopy: true as const }
        : {}),
      ...(session.draft.kind === 'draft' && (session.draft.originRecordId ?? session.draft.parentRecordId)
        ? { draftRecordId: session.draft.originRecordId ?? session.draft.parentRecordId! }
        : {}),
    };
  }
  private publish(session: HeldSession): void {
    if (this.stopping || session.closed || this.quiescedAccounts.has(session.account.accountId)) return;
    try {
      requireEmailAccount(this.deps.db(), session.account);
    } catch {
      return;
    }
    this.deps.emit(this.status(session));
  }
  private touch(session: HeldSession): void {
    session.usedAt = this.deps.now();
    this.reviewHolds();
  }
  private reviewHolds(): void {
    if (!this.deps.holdReads || this.stopping) return;
    const now = this.deps.now(),
      next = new Set<string>();
    // A session frozen with no provider write still owed (an accepted, sent or lost send) holds nothing: Check again
    // needs the acquisition that brings in its Sent message while the composer stays open (BUG-016).
    const writesNoMore = (state: ComposeState): boolean =>
      state.state === 'accepted' || state.state === 'sent' || (state.state === 'unknown' && state.operation === 'send');
    for (const session of this.sessions.values())
      if (
        !session.closed &&
        session.draft.savePolicy === 'provider' &&
        session.account.provider === 'gmail' &&
        !writesNoMore(session.state) &&
        now - session.usedAt < 600_000
      )
        next.add(session.account.accountId);
    for (const account of next) this.deps.holdReads(account, now + 60_000);
    for (const account of this.heldAccounts) if (!next.has(account)) this.deps.holdReads(account, 0);
    this.heldAccounts.clear();
    for (const account of next) this.heldAccounts.add(account);
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = next.size
      ? setTimeout(() => {
          this.holdTimer = null;
          this.reviewHolds();
        }, 20_000)
      : null;
  }
}
