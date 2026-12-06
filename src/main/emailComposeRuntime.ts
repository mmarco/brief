import type { Db } from '../db/index';
import { readEmailDraft, requireEmailAccount } from '../db/email-compose/drafts';
import { latestEmailAttemptForDraft } from '../db/email-compose/attempts';
import { acceptedGmailAttemptIdsForAccount } from '../db/email-compose/sentEvidence';
import { listEmailFiles, removeEmailFile, selectEmailFiles } from '../db/email-compose/files';
import type { EmailAttempt, PrivateEmailDraft } from '../db/email-compose/types';
import { parseAddressList, type ComposeCapabilities, type ComposeStatus } from '../shared/web/emailCompose';
import type { ComposeAccountFence, EmailComposeProvider, RenderedEmail } from '../shared/node/emailComposeProvider';
import type { EmailComposeIpcDeps } from './ipc/emailCompose';
import type { EmailMarkupService } from './emailCompose/markup';
import { EmailComposeService, UnsupportedEmailMarkupError, type EmailComposeDeps } from './emailCompose/service';
import { createComposeFileStore, type ComposeFileOwner } from './emailCompose/files';
import { EmailSendCoordinator } from './emailCompose/send';
import { recoverEmailCompose } from './emailCompose/recovery';

export interface EmailComposeRuntimeDeps {
  db(): Db;
  filesRoot: string;
  now(): number;
  account: EmailComposeDeps['account'];
  resolveTarget: EmailComposeDeps['resolveTarget'];
  previewReply?: EmailComposeDeps['previewReply'];
  initializeDraft?: EmailComposeDeps['initializeDraft'];
  adoptProviderSnapshot?: EmailComposeDeps['adoptProviderSnapshot'];
  providerFor(
    account: ComposeAccountFence,
    draft: PrivateEmailDraft | null,
    signal: AbortSignal,
  ): Promise<EmailComposeProvider>;
  capabilities(account: ComposeAccountFence): ComposeCapabilities;
  markup: Pick<EmailMarkupService, 'render' | 'import' | 'dispose'>;
  accounts: EmailComposeIpcDeps['accounts'];
  enableMailSending: EmailComposeIpcDeps['enableMailSending'];
  pickFiles(): Promise<string[]>;
  emit(event: ComposeStatus): void;
  quitAnswer: EmailComposeIpcDeps['quitAnswer'];
  threadFor?(draft: PrivateEmailDraft): Promise<RenderedEmail['thread']>;
  holdReads?: EmailComposeDeps['holdReads'];
  /** A confirmed reply's parent (EmailSendDeps.onReplyConfirmed); main marks its conversation answered. */
  onReplyConfirmed?(parentRecordId: string, sentAt: number, accountId: string): void | Promise<void>;
  /** Asks for acquisition of the draft's account before a scheduled Gmail check (EmailSendDeps.requestAcquisition). */
  requestAcquisition?(composeId: string): void;
}

/** One composition owner; provider acquisition remains behind its existing read owners. */
export function createEmailComposeRuntime(deps: EmailComposeRuntimeDeps) {
  const files = createComposeFileStore({ db: deps.db, root: deps.filesRoot, now: deps.now });
  const owner = (draft: PrivateEmailDraft): ComposeFileOwner => ({
    accountId: draft.accountId,
    generation: draft.generation,
    draftId: draft.id,
    revision: draft.revision,
  });
  const needDraft = (id: string): PrivateEmailDraft => {
    const draft = readEmailDraft(deps.db(), id);
    if (!draft) throw new Error('email-compose-draft-gone');
    requireEmailAccount(deps.db(), draft);
    return draft;
  };
  const attachments = (id: string) =>
    listEmailFiles(deps.db(), id).map((file) => ({
      attachmentId: file.id,
      name: file.name,
      size: file.size,
      forwarded: false,
    }));
  const provider = (account: ComposeAccountFence, draft?: PrivateEmailDraft): EmailComposeProvider => {
    const call = async <T>(signal: AbortSignal, action: (port: EmailComposeProvider) => Promise<T>): Promise<T> => {
      requireEmailAccount(deps.db(), account);
      const port = await deps.providerFor(account, draft ?? null, signal);
      if (signal.aborted) throw new Error('email-compose-cancelled');
      requireEmailAccount(deps.db(), account);
      return action(port);
    };
    return {
      capabilities: () => deps.capabilities(account),
      readDraft: (binding, signal) => call(signal, (port) => port.readDraft(binding, signal)),
      saveDraft: (input, signal) => call(signal, (port) => port.saveDraft(input, signal)),
      discardDraft: (input, signal) => call(signal, (port) => port.discardDraft(input, signal)),
      dispatch: (input, signal) => call(signal, (port) => port.dispatch(input, signal)),
      checkOutcome: (input, signal) => call(signal, (port) => port.checkOutcome(input, signal)),
    };
  };
  let emailSender: EmailSendCoordinator;
  const service = new EmailComposeService({
    db: deps.db,
    now: deps.now,
    account: deps.account,
    resolveTarget: deps.resolveTarget,
    ...(deps.previewReply ? { previewReply: deps.previewReply } : {}),
    ...(deps.initializeDraft ? { initializeDraft: deps.initializeDraft } : {}),
    provider,
    ...(deps.adoptProviderSnapshot ? { adoptProviderSnapshot: deps.adoptProviderSnapshot } : {}),
    ...(deps.holdReads ? { holdReads: deps.holdReads } : {}),
    attachments,
    emit: deps.emit,
    cleanupDraft: (draft) => files.releaseComposeFiles(owner(draft)),
    cancelSend: async (id) => {
      if (!(await emailSender.undo(id))) throw new Error('email-compose-send-held');
    },
    cloneFiles: async (from, to) => {
      const held = await files.resolveComposeFiles(
        owner(from),
        listEmailFiles(deps.db(), from.id).map((file) => file.id),
      );
      await files.stageComposeFiles(
        owner(to),
        held.map((file) => file.path),
      );
    },
    render: async (draft) => {
      const account = await deps.account(draft.accountId);
      requireEmailAccount(deps.db(), account);
      const rendered = await deps.markup.render(draft.id, draft.revision, draft.fields.markdown);
      if (rendered.kind !== 'ok') throw new UnsupportedEmailMarkupError([...rendered.reasons]);
      return {
        from: account.address,
        to: parseAddressList(draft.fields.to).valid,
        cc: parseAddressList(draft.fields.cc).valid,
        bcc: parseAddressList(draft.fields.bcc).valid,
        subject: draft.fields.subject,
        html: rendered.html,
        text: rendered.text,
        semanticFingerprint: rendered.semanticFingerprint,
        files: await files.resolveComposeFiles(
          owner(draft),
          listEmailFiles(deps.db(), draft.id).map((file) => file.id),
        ),
        thread: (await deps.threadFor?.(draft)) ?? null,
      };
    },
    importDraft: async (snapshot) => {
      const imported = await deps.markup.import(snapshot.message.html);
      return {
        fields: {
          to: snapshot.message.to.join(', '),
          cc: snapshot.message.cc.join(', '),
          bcc: snapshot.message.bcc.join(', '),
          subject: snapshot.message.subject,
          markdown: imported.markdown,
        },
        lossyFeatures: [...imported.lossyFeatures],
      };
    },
  });
  emailSender = new EmailSendCoordinator({
    db: deps.db,
    now: deps.now,
    provider: (account, attempt) => provider(account, attempt ? needDraft(attempt.draftId) : undefined),
    materialize: async (attempt: EmailAttempt) => ({
      ...attempt.snapshot.message,
      files: await files.resolveComposeFiles(
        {
          accountId: attempt.accountId,
          generation: attempt.snapshot.binding.generation,
          draftId: attempt.draftId,
          revision: attempt.localRevision,
          attemptId: attempt.id,
        },
        attempt.snapshot.message.files.map((file) => file.id),
      ),
    }),
    emit: (id, state) => {
      const attempt = latestEmailAttemptForDraft(deps.db(), id);
      if (attempt) service.setSendState(id, attempt.localRevision, state);
    },
    onReplyConfirmed: (parentRecordId, sentAt, accountId) => deps.onReplyConfirmed?.(parentRecordId, sentAt, accountId),
    requestAcquisition: (attempt) => deps.requestAcquisition?.(attempt.draftId),
  });
  /** Explicit Sends between the click and their Undo countdown; stop() awaits them after the drain. */
  const sendsInFlight = new Set<Promise<void>>();
  const session = (id: string) => {
    const held = service.session(id);
    if (!held) throw new Error('email-compose-draft-gone');
    return held;
  };
  const operations: EmailComposeIpcDeps = {
    open: (target) => service.open(target),
    previewReply: (target) => service.previewReply(target),
    save: (id, revision, fields) => service.save(id, revision, fields),
    flush: (id) => service.flush(id),
    send: async (id, revision) => {
      // Pending from its arrival: a quit drain that begins during the provider flush and verify admits it and it
      // dispatches once; one arriving after the drain began is recorded Not sent (REV-32, D4). Held so stop() also
      // waits for that refusal's write.
      const flight = (async () => {
        await emailSender.request(id, revision, () => service.prepareSend(id, revision));
      })();
      sendsInFlight.add(flight);
      try {
        await flight;
      } finally {
        sendsInFlight.delete(flight);
      }
      return session(id);
    },
    undo: async (id) => {
      await emailSender.undo(id);
      return session(id);
    },
    checkSent: async (id) => {
      const state = session(id).status;
      if (state.state === 'unknown' && state.operation !== 'send') return service.recheckOperation(id);
      const attempt = latestEmailAttemptForDraft(deps.db(), id);
      if (!attempt) throw new Error('email-compose-no-uncertain-attempt');
      await emailSender.checkOutcome(attempt.id);
      return session(id);
    },
    resolveConflict: (id, choice, revision) => service.resolveConflict(id, choice, revision),
    resolveImport: (id, choice, revision) => service.resolveImport(id, choice, revision),
    cloneFrom: (id, revision, accountId) => service.cloneFrom(id, revision, accountId),
    close: (id) => service.close(id),
    discard: (id) => service.discard(id),
    abandon: (id) => service.abandon(id),
    pickAttachments: async (id, revision) => {
      const updated = await service.changeFiles(id, revision, async (draft) => {
        const picked = await deps.pickFiles();
        if (!picked.length) return null;
        const selected = listEmailFiles(deps.db(), id).map((file) => file.id);
        const staged = await files.stageComposeFiles(owner(draft), picked, { selected: false });
        return () =>
          selectEmailFiles(deps.db(), owner(draft), [...selected, ...staged.map((file) => file.attachmentId)]);
      });
      return { session: updated, refused: 0, unreadable: 0 };
    },
    removeAttachment: async (id, revision, attachmentId) => {
      const updated = await service.changeFiles(id, revision, async (draft) => {
        if (!listEmailFiles(deps.db(), id).some((file) => file.id === attachmentId))
          throw new Error('email-compose-file-unavailable');
        return () => removeEmailFile(deps.db(), id, attachmentId, draft.accountId, draft.generation);
      });
      await files.releaseComposeFiles(owner(needDraft(id)));
      return updated;
    },
    accounts: deps.accounts,
    enableMailSending: deps.enableMailSending,
    quitAnswer: deps.quitAnswer,
  };
  const recoveries = new Map<string, { controller: AbortController; flight: Promise<void> }>();
  const acquiredChecks = new Map<string, Promise<void>>();
  const quiescedAccounts = new Set<string>();
  let stopping: Promise<void> | null = null;
  const checkAcquiredSent = (accountId: string): Promise<void> => {
    if (stopping || quiescedAccounts.has(accountId)) return Promise.resolve();
    const existing = acquiredChecks.get(accountId);
    if (existing) return existing;
    const flight = (async () => {
      for (const id of acceptedGmailAttemptIdsForAccount(deps.db(), accountId, 4)) {
        if (stopping || quiescedAccounts.has(accountId)) break;
        try {
          await emailSender.checkOutcome(id);
        } catch {
          // Account changes and failed local checks leave the accepted receipt recoverable.
        }
      }
    })().finally(() => acquiredChecks.delete(accountId));
    acquiredChecks.set(accountId, flight);
    return flight;
  };
  const recover = async (accountIds: readonly string[]): Promise<void> => {
    if (stopping) throw new Error('email-compose-stopped');
    const flights = [...new Set(accountIds)]
      .filter((accountId) => !quiescedAccounts.has(accountId))
      .map((accountId) => {
        const existing = recoveries.get(accountId);
        if (existing) return existing.flight;
        const controller = new AbortController();
        const flight = recoverEmailCompose({
          db: deps.db,
          accountIds: [accountId],
          now: deps.now,
          signal: controller.signal,
          checkOutcome: (id) => emailSender.checkOutcome(id),
        }).finally(() => {
          if (recoveries.get(accountId)?.controller === controller) recoveries.delete(accountId);
        });
        recoveries.set(accountId, { controller, flight });
        return flight;
      });
    await Promise.all(flights);
  };
  return {
    service,
    sender: emailSender,
    operations,
    files,
    recover,
    checkAcquiredSent,
    quiesceAccount: async (accountId: string) => {
      quiescedAccounts.add(accountId);
      const recovery = recoveries.get(accountId);
      const acquired = acquiredChecks.get(accountId);
      recovery?.controller.abort();
      const results = await Promise.allSettled([
        emailSender.stop(accountId),
        service.quiesceAccount(accountId),
        ...(recovery ? [recovery.flight] : []),
        ...(acquired ? [acquired] : []),
      ]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    },
    /**
     * A normal Quit (REV-32, D4). A pending Send first drains: its countdown finishes (Undo still works), it
     * dispatches once, and its result is awaited up to QUIT_SEND_SETTLE_MS. Only then does the sender stop, never
     * overlapping the drain: a dispatch the bound aborted has left the sender's owned sends, and only the drain
     * awaits its provider work. Sessions stop after the drain, so its outcome still reaches the composer.
     */
    stop: () =>
      (stopping ??= (async () => {
        const activeRecoveries = [...recoveries.values()];
        const activeAcquired = [...acquiredChecks.values()];
        for (const recovery of activeRecoveries) recovery.controller.abort();
        const drained = await Promise.allSettled([emailSender.drainForQuit()]);
        const results = await Promise.allSettled([
          emailSender.stop(),
          service.stop(),
          // A refused Send is its own caller's error, not the quit's.
          ...[...sendsInFlight].map((flight) => flight.catch(() => undefined)),
          ...activeRecoveries.map((recovery) => recovery.flight),
          ...activeAcquired,
        ]);
        results.unshift(...drained);
        await deps.markup.dispose();
        const failure = results.find((result) => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      })()),
  };
}
