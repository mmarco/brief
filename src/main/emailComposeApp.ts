import type { Db } from '../db';
import { emailAccountFacts, emailAccountIds } from '../db/email-compose/accounts';
import { emailComposeTarget, type HeldEmailTarget } from '../db/email-compose/targets';
import { readEmailDraft, requireEmailAccount } from '../db/email-compose/drafts';
import { listEmailFiles } from '../db/email-compose/files';
import { heldReplyParent } from '../db/email-compose/replyParent';
import type { PrivateEmailDraft } from '../db/email-compose/types';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftBinding,
  RenderedEmail,
} from '../shared/node/emailComposeProvider';
import type { ComposeCapabilities } from '../shared/web/emailCompose';
import type { EmailMarkupService } from './emailCompose/markup';
import type { InspectionDetail } from '../shared/web/sourceInspection';
import { createEmailComposeRuntime, type EmailComposeRuntimeDeps } from './emailComposeRuntime';
import { createProviderTargetResolver, createReplyPreviewer } from './emailCompose/providerTargets';
import type { createEmailComposeProviders } from './emailCompose/providers';
import type { createComposeFileStore } from './emailCompose/files';
import { resolveSourceFile, type FileSource } from './storage/sourceFileResolution';

type ProviderPorts = ReturnType<typeof createEmailComposeProviders>;
export interface EmailComposeAppDeps {
  db(): Db;
  filesRoot: string;
  sourceFilesRoot(source: FileSource): string;
  markup: EmailComposeRuntimeDeps['markup'] & Pick<EmailMarkupService, 'prepareReplyQuote'>;
  providers(files: ReturnType<typeof createComposeFileStore>): ProviderPorts;
  capabilities(account: ComposeAccountFence): ComposeCapabilities;
  initialBinding(held: HeldEmailTarget, signal: AbortSignal): Promise<ProviderDraftBinding>;
  readDetail(recordId: string): Promise<InspectionDetail | null>;
  pickFiles: EmailComposeRuntimeDeps['pickFiles'];
  emit: EmailComposeRuntimeDeps['emit'];
  quitAnswer: EmailComposeRuntimeDeps['quitAnswer'];
  now(): number;
  holdReads?: EmailComposeRuntimeDeps['holdReads'];
  onReplyConfirmed?: EmailComposeRuntimeDeps['onReplyConfirmed'];
  requestAcquisition?: EmailComposeRuntimeDeps['requestAcquisition'];
}

/** Joins existing source/account owners to private preparation; no normal source records are written here. */
export function createEmailComposeApp(deps: EmailComposeAppDeps) {
  let runtime: ReturnType<typeof createEmailComposeRuntime>;
  let ports: ProviderPorts;
  const account = async (id: string) => emailAccountFacts(deps.db(), id);
  const exactHeld = (draft: PrivateEmailDraft) => {
    const held = draft.parentRecordId ? emailComposeTarget(deps.db(), draft.parentRecordId) : null;
    if (
      !held ||
      held.accountId !== draft.accountId ||
      held.generation !== draft.generation ||
      held.provider !== draft.provider
    )
      throw new Error('email-compose-target-gone');
    return held;
  };
  const exactDetail = async (held: HeldEmailTarget) => {
    const detail = await deps.readDetail(held.recordId);
    const live = emailComposeTarget(deps.db(), held.recordId);
    if (!detail || detail.accountId !== held.accountId || !live || JSON.stringify(live) !== JSON.stringify(held))
      throw new Error('email-compose-target-changed');
    return detail;
  };
  const providerFor = async (
    owner: ComposeAccountFence,
    draft: PrivateEmailDraft | null,
    signal: AbortSignal,
  ): Promise<EmailComposeProvider> => {
    try {
      return await ports.providerFor(owner, draft, signal);
    } catch (error) {
      // Construction has not entered a provider effect. A missing credential/grant is a known refusal.
      const code =
        error instanceof Error && /permission|scope|reconnect/.test(error.message)
          ? 'permission-missing'
          : 'email-compose-provider-unavailable';
      return {
        capabilities: () => deps.capabilities(owner),
        readDraft: async () => ({ kind: 'unavailable', code }),
        saveDraft: async () => ({ kind: 'unavailable', code }),
        discardDraft: async () => ({ kind: 'unavailable', code }),
        dispatch: async () => ({ kind: 'not-sent', code }),
        checkOutcome: async () => ({ kind: 'unknown' }),
      };
    }
  };
  runtime = createEmailComposeRuntime({
    db: deps.db,
    filesRoot: deps.filesRoot,
    now: deps.now,
    account,
    markup: deps.markup,
    providerFor,
    capabilities: deps.capabilities,
    emit: deps.emit,
    // A read of held data: no session, draft or provider request.
    previewReply: createReplyPreviewer({ db: deps.db, account }),
    resolveTarget: createProviderTargetResolver({
      db: deps.db,
      account,
      prepareReplyQuote: (markdown) => deps.markup.prepareReplyQuote(markdown),
      readBody: async (held) => {
        const detail = await exactDetail(held);
        return { markdown: detail.bodyMd ?? '', complete: detail.bodyStatus === 'ok' && detail.bodyMd !== null };
      },
    }),
    resolveDraftOriginBinding: async (recordId, owner, signal) => {
      const held = emailComposeTarget(deps.db(), recordId);
      if (
        !held ||
        !held.isDraft ||
        held.provider !== owner.provider ||
        held.accountId !== owner.accountId ||
        held.generation !== owner.generation
      )
        throw new Error('email-compose-target-changed');
      const binding = await deps.initialBinding(held, signal);
      const current = emailComposeTarget(deps.db(), recordId);
      if (signal.aborted || !current || JSON.stringify(current) !== JSON.stringify(held))
        throw new Error('email-compose-target-changed');
      return binding;
    },
    initializeDraft: async (draft, _target, signal) => {
      const live = () => {
        if (signal.aborted) throw new Error('email-compose-account-changed');
      };
      live();
      if (draft.kind === 'draft') {
        const held = exactHeld(draft);
        const binding = await deps.initialBinding(held, signal);
        live();
        requireEmailAccount(deps.db(), draft);
        const port = await providerFor(draft, draft, signal);
        live();
        const result = await port.readDraft(binding, signal);
        live();
        if (result.kind !== 'found') throw new Error(result.kind === 'gone' ? 'email-compose-draft-gone' : result.code);
        const imported = await deps.markup.import(result.snapshot.message.html);
        const inReplyTo = result.snapshot.message.inReplyTo?.trim() ?? '';
        const replyParentRecordId = inReplyTo ? heldReplyParent(deps.db(), held.recordId, inReplyTo) : null;
        const lostThread = (!!inReplyTo || result.snapshot.message.thread !== null) && !replyParentRecordId;
        live();
        requireEmailAccount(deps.db(), draft);
        ports.adoptProviderSnapshot(readEmailDraft(deps.db(), draft.id)!, result.snapshot);
        return {
          snapshot: result.snapshot,
          fields: {
            to: result.snapshot.message.to.join(', '),
            cc: result.snapshot.message.cc.join(', '),
            bcc: result.snapshot.message.bcc.join(', '),
            subject: result.snapshot.message.subject,
            markdown: imported.markdown,
          },
          lossyFeatures: [...imported.lossyFeatures, ...(lostThread ? ['reply-threading'] : [])],
          ...(replyParentRecordId ? { replyParentRecordId } : {}),
        };
      }
      if (draft.kind !== 'forward') return;
      const held = exactHeld(draft),
        detail = await exactDetail(held);
      live();
      if (detail.source !== 'gmail' && detail.source !== 'apple-mail' && detail.source !== 'outlook-mail')
        throw new Error('email-compose-target-changed');
      for (const attachment of detail.attachments) {
        const source = await resolveSourceFile(deps.db(), deps.sourceFilesRoot, attachment.id);
        live();
        if (!source || source.source !== draft.provider || source.accountId !== draft.accountId || !source.current())
          throw new Error('email-compose-forward-file-unavailable');
        const staged = await runtime.files.stageComposeFiles(
          { accountId: draft.accountId, generation: draft.generation, draftId: draft.id, revision: draft.revision },
          [source.path],
          { mimeTypes: [attachment.mimeType] },
        );
        live();
        const copied = listEmailFiles(deps.db(), draft.id).find((file) => file.id === staged[0]?.attachmentId);
        if (!copied || copied.sha256 !== source.digest || !source.current())
          throw new Error('email-compose-forward-file-changed');
      }
    },
    adoptProviderSnapshot: (draft, snapshot) => ports.adoptProviderSnapshot(draft, snapshot),
    threadFor: async (draft): Promise<RenderedEmail['thread']> => {
      const importedReply = draft.savePolicy === 'local' && draft.kind === 'draft' && !!draft.replyParentRecordId;
      if (!importedReply && !['reply', 'reply-all', 'forward'].includes(draft.kind)) return null;
      const parentId = importedReply ? draft.replyParentRecordId : draft.parentRecordId;
      const held = parentId ? emailComposeTarget(deps.db(), parentId) : null;
      if (
        !held ||
        held.isDraft ||
        held.accountId !== draft.accountId ||
        held.generation !== draft.generation ||
        held.provider !== draft.provider
      )
        throw new Error('email-compose-target-gone');
      const kind = importedReply ? 'reply' : draft.kind,
        payload = held.payload;
      const header = (name: string) =>
        payload.source === 'outlook-mail'
          ? ''
          : (payload.headers.find((row) => row.name.toLowerCase() === name)?.value ?? '');
      const messageId =
        payload.source === 'outlook-mail'
          ? payload.internetMessageId
          : payload.source === 'apple-mail'
            ? (payload.rfcMessageId ?? header('message-id'))
            : header('message-id');
      return {
        kind: kind as 'reply' | 'reply-all' | 'forward',
        parentRecordId: held.recordId,
        nativeParentId: payload.messageId,
        inReplyTo: messageId || null,
        references:
          header('references')
            .match(/<[^<>\r\n]+>/g)
            ?.slice(-50) ?? [],
      };
    },
    accounts: async () => {
      return emailAccountIds(deps.db()).flatMap((id) => {
        try {
          const facts = emailAccountFacts(deps.db(), id);
          if (!deps.capabilities(facts).newMessage) return [];
          return [{ accountId: id, provider: facts.provider, address: facts.address }];
        } catch {
          return [];
        }
      });
    },
    pickFiles: deps.pickFiles,
    quitAnswer: deps.quitAnswer,
    ...(deps.holdReads ? { holdReads: deps.holdReads } : {}),
    ...(deps.onReplyConfirmed ? { onReplyConfirmed: deps.onReplyConfirmed } : {}),
    ...(deps.requestAcquisition ? { requestAcquisition: deps.requestAcquisition } : {}),
  });
  ports = deps.providers(runtime.files);
  return {
    ...runtime,
    operations: {
      ...runtime.operations,
      cloneFrom: async (id: string, revision: number, accountId: string) => {
        await account(accountId);
        return runtime.operations.cloneFrom(id, revision, accountId);
      },
    },
  };
}
