import { requireSourceOperation, sourceCapabilities } from './platform/capabilities';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../db';
import { emailAccountFacts } from '../db/email-compose/accounts';
import { readEmailDraft, requireEmailAccount } from '../db/email-compose/drafts';
import { recordProviderRevision } from '../db/email-compose/revisions';
import { selectEmailFiles } from '../db/email-compose/files';
import { writeWithoutHolding } from '../db/writeRetry';
import type { HeldEmailTarget } from '../db/email-compose/targets';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftBinding,
} from '../shared/node/emailComposeProvider';
import type { ComposeCapabilities, EnableSendingResult } from '../shared/web/emailCompose';
import { defaultMailIndexPath } from '../connectors/apple-mail/path';
import { createMailAutomation } from '../connectors/apple-mail/mail-automation';
import { createOutlookGraphWriter } from '../connectors/outlook-mail/graph-writer';
import { createOutlookGraph } from '../connectors/outlook-mail/graph-client';
import { buildGmailWriter, buildGmailClient, gmailCredentials, googleConnection } from './sources/google/group';
import { microsoftConnection, outlookMailFixtureMode } from './sources/microsoft/connection';
import { devFixtures, requireDevFixtures } from './devFixturePort';
import { countingFetch } from './qaRequestLog';
import { createEmailComposeProviders } from './emailCompose/providers';
import { createAppleMailContext } from './emailCompose/appleMailContext';
import { loadNativeMailQaAuthorization, type NativeMailQaAuthorization } from './emailCompose/appleMailQa';
import type { EmailMarkupService } from './emailCompose/markup';
import type { createComposeFileStore } from './emailCompose/files';

interface BindingDeps {
  platform?: string;
  db(): Db;
  profileRoot: string;
  markup: Pick<EmailMarkupService, 'import' | 'render'>;
  outlookWrite: {
    ensureMailWrite(key: string, signal?: AbortSignal): Promise<EnableSendingResult>;
    mailWriteStatus(key: string): string;
  };
  googleConsent(accountId: string, key: string): Promise<EnableSendingResult>;
  changed(): void;
}
const supported = (): ComposeCapabilities => ({
  newMessage: true,
  reply: true,
  replyAll: true,
  forward: true,
  editDraft: true,
  unavailableReason: null,
});
// Enabled only after the real native fidelity gate is recorded for this implementation.
const APPLE_MAIL_FIDELITY_VERIFIED = false;

/**
 * Dev-only `check-fail` (BRIEF_GMAIL_FIXTURE_COMPOSE / BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE, complete-uat-ws08-compose-sending
 * D8), through the fixture port only: Check again's Sent-evidence read fails. Nothing is installed in a packaged build.
 */
const fixtureCheckFails = (owner: ComposeAccountFence): boolean => {
  const fixture = devFixtures();
  if (!fixture) return false;
  if (owner.provider === 'gmail') return fixture.gmailComposeOutcomes().has('check-fail');
  if (owner.provider === 'outlook-mail') return fixture.outlookComposeOutcomes().has('check-fail');
  return false;
};

export function createEmailComposeBindings(deps: BindingDeps) {
  const platform = deps.platform ?? process.platform;
  const automation = createMailAutomation();
  let qaAuthorization: NativeMailQaAuthorization | null = null;
  let qaLoading: Promise<void> | null = null;
  const ready = (): Promise<void> => {
    if (!sourceCapabilities(platform).nativeApple) return Promise.resolve();
    qaLoading ??= loadNativeMailQaAuthorization({ profileRoot: deps.profileRoot })
      .then((authorization) => {
        qaAuthorization = authorization;
      })
      .catch(() => {
        qaAuthorization = null;
      });
    return qaLoading;
  };
  const facts = (owner: ComposeAccountFence) => {
    requireEmailAccount(deps.db(), owner);
    return emailAccountFacts(deps.db(), owner.accountId);
  };
  const indexPath = () => process.env.BRIEF_APPLE_MAIL_INDEX_PATH ?? defaultMailIndexPath(homedir());
  const qaAllowed = (owner: ComposeAccountFence): boolean => {
    if (APPLE_MAIL_FIDELITY_VERIFIED) return true;
    if (!qaAuthorization || owner.provider !== 'apple-mail') return false;
    try {
      const account = facts(owner);
      return !!account.nativeAccountId && qaAuthorization.permitsAccount(account.nativeAccountId, account.address);
    } catch {
      return false;
    }
  };
  const guardedAutomation = (owner: ComposeAccountFence): typeof automation => ({
    runMailCommand: async (command, signal) => {
      requireSourceOperation(platform, 'apple-mail', 'send');
      if (!APPLE_MAIL_FIDELITY_VERIFIED) {
        try {
          const account = facts(owner);
          if (
            !qaAllowed(owner) ||
            !account.nativeAccountId ||
            command.account.accountId !== owner.accountId ||
            command.account.nativeAccountId !== account.nativeAccountId ||
            (command.kind === 'create' && command.from !== account.address) ||
            (command.kind === 'dispatch' && !qaAuthorization?.permitsDispatch(command))
          )
            return { kind: 'unavailable', code: 'email-compose-qa-denied' };
        } catch {
          return { kind: 'unavailable', code: 'email-compose-qa-denied' };
        }
      }
      return automation.runMailCommand(command, signal);
    },
  });
  const apple = (path: string, owner: ComposeAccountFence) =>
    createAppleMailContext({ db: deps.db, indexPath: path, automation: guardedAutomation(owner), now: Date.now });
  const writeGranted = (owner: ComposeAccountFence): boolean => {
    const account = facts(owner);
    if (owner.provider === 'gmail') {
      const granted = googleConnection().granted(account.key);
      return granted.has('gmail') && granted.has('gmailCompose');
    }
    return owner.provider !== 'outlook-mail' || deps.outlookWrite.mailWriteStatus(account.key) === 'granted';
  };
  const graphFetch = () =>
    outlookMailFixtureMode() ? requireDevFixtures().outlookGraphFetch() : countingFetch('outlook-mail');
  const graphToken = async (owner: ComposeAccountFence) => {
    const account = facts(owner);
    if (!account.microsoft) throw new Error('email-compose-account-changed');
    return deps.outlookWrite.mailWriteStatus(account.key) === 'granted'
      ? microsoftConnection().mailWriteAccessToken(account.microsoft)
      : microsoftConnection().accessToken(account.microsoft, 'outlook-mail');
  };
  return {
    ready,
    mailWriteGranted: writeGranted,
    capabilities: (owner: ComposeAccountFence) =>
      owner.provider === 'apple-mail' &&
      (!sourceCapabilities(platform).nativeApple || (!devFixtures()?.appleMailOn() && !qaAllowed(owner)))
        ? {
            newMessage: false,
            reply: false,
            replyAll: false,
            forward: false,
            editDraft: false,
            unavailableReason: 'Apple Mail native draft fidelity has not been verified on this runtime',
          }
        : supported(),
    enableMailSending: async (accountId: string): Promise<EnableSendingResult> => {
      const account = emailAccountFacts(deps.db(), accountId);
      requireSourceOperation(platform, account.provider, 'send');
      if (account.provider === 'gmail') return deps.googleConsent(accountId, account.key);
      if (account.provider === 'outlook-mail') return deps.outlookWrite.ensureMailWrite(account.key);
      // macOS Automation asks only when the user actually prepares a provider draft or explicitly sends.
      return { allowed: true };
    },
    initialBinding: async (held: HeldEmailTarget, signal: AbortSignal): Promise<ProviderDraftBinding> => {
      requireSourceOperation(platform, held.provider, 'send');
      await ready();
      const owner = { provider: held.provider, accountId: held.accountId, generation: held.generation },
        account = facts(owner);
      if (held.provider === 'gmail') {
        const id = await buildGmailWriter(account.key, signal).findDraftByMessageId(held.payload.messageId);
        if (!id) throw new Error('email-compose-draft-gone');
        return { ...owner, provider: 'gmail', draftId: id, messageId: held.payload.messageId };
      }
      if (held.provider === 'outlook-mail')
        return { ...owner, provider: 'outlook-mail', messageId: held.payload.messageId };
      const fixture = devFixtures();
      if (fixture?.appleMailOn()) {
        const binding = fixture.appleMailComposeBinding(deps.profileRoot, owner, held.payload.messageId);
        if (!binding) throw new Error('email-compose-draft-gone');
        return binding;
      }
      if (held.payload.source !== 'apple-mail') throw new Error('email-compose-target-changed');
      if (!qaAllowed(owner)) throw new Error('email-compose-native-account-unavailable');
      const native = await apple(indexPath(), owner).resolveAccount(owner.accountId, owner.generation, signal);
      if (
        !native ||
        (!APPLE_MAIL_FIDELITY_VERIFIED && !qaAuthorization?.permitsAccount(native.nativeAccountId, account.address))
      )
        throw new Error('email-compose-native-account-unavailable');
      return {
        ...owner,
        provider: 'apple-mail',
        storeEpoch: native.storeEpoch,
        nativeAccountId: native.nativeAccountId,
        mailboxId: held.payload.mailboxKey,
        messageId: held.payload.messageId,
      };
    },
    providers(files: ReturnType<typeof createComposeFileStore>) {
      const make = (owner: ComposeAccountFence) => {
        const path = owner.provider === 'apple-mail' ? indexPath() : '<not-selected>';
        return createEmailComposeProviders({
          db: deps.db,
          files: () => files,
          stagingRoot: join(deps.profileRoot, 'email-provider-staging'),
          markup: deps.markup,
          authorize: (fileOwner) => {
            const draft = readEmailDraft(deps.db(), fileOwner.draftId);
            if (
              !draft ||
              draft.accountId !== fileOwner.accountId ||
              draft.generation !== fileOwner.generation ||
              draft.revision !== fileOwner.revision
            )
              throw new Error('email-compose-stale-draft');
            requireEmailAccount(deps.db(), draft);
          },
          gmailWriterFor: (account, signal) => buildGmailWriter(facts(account).key, signal),
          gmailDownload: async (account, messageId, attachmentId, destination, signal) => {
            const selected = facts(account),
              credentials = gmailCredentials(),
              tokens = googleConnection().load(selected.key);
            if (!credentials || !tokens) throw new Error('reconnect-needed');
            // An owned draft read is not an acquisition walk and must not wait on its own D10 hold.
            await buildGmailClient(credentials, tokens, signal, selected.key).downloadSourceAttachment(
              messageId,
              attachmentId,
              destination,
              signal,
            );
            facts(account);
          },
          outlookWriterFor: async (account, signal) =>
            createOutlookGraphWriter({
              ...(await graphToken(account)),
              accountAddress: facts(account).address,
              fetchImpl: graphFetch(),
              signal,
            }),
          outlookDownload: async (account, messageId, attachment, destination, signal) => {
            const graph = createOutlookGraph({ ...(await graphToken(account)), fetchImpl: graphFetch(), signal });
            await graph.downloadAttachment(messageId, attachment.id, 'file', destination, signal);
            facts(account);
          },
          recordObserved: async (draft, operationId, snapshot) => {
            if (!snapshot) return;
            await writeWithoutHolding(deps.db(), () =>
              recordProviderRevision(deps.db(), {
                draftId: draft.id,
                operationId,
                localRevision: draft.revision,
                snapshot,
                stage: 'prepared',
                now: Date.now(),
              }),
            );
          },
          apple: {
            ...apple(path, owner),
            indexPath: path,
            automation: guardedAutomation(owner),
            nativeFidelityVerified: qaAllowed(owner),
            readSentEvidence: async () => null,
          },
        });
      };
      return {
        adoptProviderSnapshot: (draft, snapshot) => {
          requireEmailAccount(deps.db(), draft);
          if (
            draft.accountId !== snapshot.binding.accountId ||
            draft.provider !== snapshot.binding.provider ||
            draft.generation !== snapshot.binding.generation
          )
            throw new Error('email-compose-provider-binding');
          selectEmailFiles(
            deps.db(),
            { accountId: draft.accountId, generation: draft.generation, draftId: draft.id, revision: draft.revision },
            snapshot.message.files.map((file) => file.id),
          );
        },
        providerFor: async (owner, draft, signal): Promise<EmailComposeProvider> => {
          requireSourceOperation(platform, owner.provider, 'send');
          await ready();
          if (owner.provider === 'apple-mail') {
            const fixture = devFixtures();
            if (fixture?.appleMailOn()) {
              const port = fixture.appleMailCompose(deps.profileRoot, owner);
              if (!port) throw new Error('email-compose-fixture-unavailable');
              return port;
            }
            if (!qaAllowed(owner)) throw new Error('email-compose-native-account-unavailable');
            const account = facts(owner);
            const native = await apple(indexPath(), owner).resolveAccount(owner.accountId, owner.generation, signal);
            if (
              !native ||
              (!APPLE_MAIL_FIDELITY_VERIFIED &&
                !qaAuthorization?.permitsAccount(native.nativeAccountId, account.address))
            )
              throw new Error('email-compose-native-account-unavailable');
          }
          const port = await make(owner).providerFor(owner, draft, signal);
          return {
            ...port,
            saveDraft: (input, abort) =>
              writeGranted(owner)
                ? port.saveDraft(input, abort)
                : Promise.resolve({ kind: 'unavailable', code: 'permission-missing' }),
            discardDraft: (input, abort) =>
              writeGranted(owner)
                ? port.discardDraft(input, abort)
                : Promise.resolve({ kind: 'unavailable', code: 'permission-missing' }),
            dispatch: (input, abort) =>
              writeGranted(owner)
                ? port.dispatch(input, abort)
                : Promise.resolve({ kind: 'not-sent', code: 'permission-missing' }),
            // A failed evidence read has no send meaning: both providers answer it `unknown`, so a forced failure
            // answers the same without reading (gmail.ts and outlook.ts checkOutcome catch it the same way).
            checkOutcome: (attempt, abort) =>
              fixtureCheckFails(owner) ? Promise.resolve({ kind: 'unknown' }) : port.checkOutcome(attempt, abort),
          };
        },
      } satisfies ReturnType<typeof createEmailComposeProviders>;
    },
  };
}
