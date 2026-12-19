import { requireSourceOperation } from './platform/capabilities';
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
import type { ComposeCapabilities } from '../shared/web/emailCompose';
import {
  microsoftBrowserPort,
  outlookBrowserDownload,
  outlookBrowserDraftWriter,
} from './sources/microsoft/browserOutlook';
import { buildGmailWriter, gmailBrowserDownload, googleBrowserPort } from './sources/google/browserGmail';
import { devFixtures } from './devFixturePort';
import { createEmailComposeProviders } from './emailCompose/providers';
import { ICLOUD_MAIL_FIDELITY_VERIFIED, icloudMailCapabilities } from './emailCompose/icloudMail';
import { appleComposePort, icloudBrowserComposeWriter } from './sources/apple/icloudCompose';
import type { EmailMarkupService } from './emailCompose/markup';
import type { createComposeFileStore } from './emailCompose/files';

interface BindingDeps {
  platform?: string;
  db(): Db;
  profileRoot: string;
  markup: Pick<EmailMarkupService, 'import' | 'render' | 'shape'>;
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

/**
 * Dev-only `check-fail` (BRIEF_GMAIL_FIXTURE_COMPOSE, complete-uat-ws08-compose-sending D8), through the fixture port
 * only: Check again's Sent-evidence read fails. Nothing is installed in a packaged build.
 */
const fixtureCheckFails = (owner: ComposeAccountFence): boolean => {
  const fixture = devFixtures();
  if (!fixture) return false;
  if (owner.provider === 'gmail') return fixture.gmailComposeOutcomes().has('check-fail');
  return false;
};

export function createEmailComposeBindings(deps: BindingDeps) {
  const platform = deps.platform ?? process.platform;
  const facts = (owner: ComposeAccountFence) => {
    requireEmailAccount(deps.db(), owner);
    return emailAccountFacts(deps.db(), owner.accountId);
  };
  const writeGranted = (owner: ComposeAccountFence): boolean => {
    // The fence: a changed or removed account throws here.
    facts(owner);
    // No provider needs a write grant here (gmail-compose and email-compose deltas): the writer refuses an account
    // that needs sign-in.
    return true;
  };
  return {
    // Apple Mail composes through the iCloud Mail session (add-browser-session-sources 10.4).
    capabilities: (owner: ComposeAccountFence) =>
      owner.provider === 'apple-mail' ? icloudMailCapabilities(ICLOUD_MAIL_FIDELITY_VERIFIED) : supported(),
    initialBinding: async (held: HeldEmailTarget, signal: AbortSignal): Promise<ProviderDraftBinding> => {
      requireSourceOperation(platform, held.provider, 'send');
      const owner = { provider: held.provider, accountId: held.accountId, generation: held.generation },
        account = facts(owner);
      if (held.provider === 'gmail') {
        const id = await buildGmailWriter(account.key, signal).findDraftByMessageId(held.payload.messageId);
        if (!id) throw new Error('email-compose-draft-gone');
        return { ...owner, provider: 'gmail', draftId: id, messageId: held.payload.messageId };
      }
      if (held.provider === 'outlook-mail')
        return { ...owner, provider: 'outlook-mail', messageId: held.payload.messageId };
      // An imported iCloud draft has no proven identity: it is not edited in place (email-compose delta).
      throw new Error('email-compose-icloud-draft-not-editable');
    },
    providers(files: ReturnType<typeof createComposeFileStore>) {
      const make = () =>
        createEmailComposeProviders({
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
              // A provider's read-back (ComposeFileOwner.observation) passes once the user typed a newer revision.
              (fileOwner.observation ? draft.revision < fileOwner.revision : draft.revision !== fileOwner.revision)
            )
              throw new Error('email-compose-stale-draft');
            requireEmailAccount(deps.db(), draft);
          },
          gmailWriterFor: (account, signal) => buildGmailWriter(facts(account).key, signal),
          gmailDownload: async (account, messageId, attachmentId, destination, signal) => {
            // The original's bytes from the account's page (add-browser-session-sources D15).
            const port = googleBrowserPort();
            if (!port) throw new Error('reconnect-needed');
            await gmailBrowserDownload(port, facts(account).key, messageId, attachmentId, destination, signal);
            facts(account);
          },
          outlookWriterFor: async (account, signal) => {
            // Writes in the account's Outlook page (add-browser-session-sources task 7.5).
            const port = microsoftBrowserPort();
            if (!port) throw new Error('reconnect-needed');
            const selected = facts(account);
            return outlookBrowserDraftWriter(port, selected.key, selected.address, signal);
          },
          outlookDownload: async (account, messageId, attachment, destination, signal) => {
            // The original's bytes from the account's page (D15).
            const port = microsoftBrowserPort();
            if (!port) throw new Error('reconnect-needed');
            const selected = facts(account);
            await outlookBrowserDownload(
              port,
              selected.key,
              selected.address,
              messageId,
              attachment.id,
              destination,
              signal,
            );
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
          icloud: {
            writerFor: (account, signal) => {
              const port = appleComposePort();
              if (!port) throw new Error('reconnect-needed');
              return icloudBrowserComposeWriter(port, facts(account).key, signal);
            },
            accountAddress: (account) => facts(account).key,
            fidelityVerified: ICLOUD_MAIL_FIDELITY_VERIFIED,
          },
        });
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
          const port = await make().providerFor(owner, draft, signal);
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
