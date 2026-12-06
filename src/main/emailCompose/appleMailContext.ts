import type { Db } from '../../db';
import { emailAccountFacts } from '../../db/email-compose/accounts';
import { emailComposeTarget } from '../../db/email-compose/targets';
import { appleMailRoleMailboxKeys } from '../../db/apple/appleMailMailboxRole';
import { activeAppleMailStore } from '../../db/email-compose/appleStoreFacts';
import { listEnvelopeMailboxUrls } from '../../db/apple/appleMailEnvelopeCatalog';
import { mailStoreBinding } from '../../connectors/apple-mail/source-reader';
import {
  mailboxPathFromUrl,
  type MailAutomationCommand,
  type MailAutomationResult,
} from '../../connectors/apple-mail/mail-automation';
import type { MailWriterDeps } from '../../connectors/apple-mail/mail-writer';
import type { NativeAppleMailDeps } from './appleMailNative';
import { persistNativeJournal, type NativeJournalEntry } from '../../db/email-compose/nativeJournal';

export interface AppleMailContextDeps {
  db(): Db;
  indexPath: string;
  automation: { runMailCommand(command: MailAutomationCommand, signal: AbortSignal): Promise<MailAutomationResult> };
  now(): number;
}

const samePath = (a: readonly string[], b: readonly string[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Account and mailbox facts are checked against both the persisted source store and Mail's read-only crosswalk. */
export function createAppleMailContext(
  deps: AppleMailContextDeps,
): Pick<NativeAppleMailDeps, 'resolveAccount' | 'resolveParent' | 'journal'> {
  const resolveAccount: MailWriterDeps['resolveAccount'] = async (accountId, generation, signal) => {
    if (signal.aborted) return null;
    try {
      const db = deps.db();
      const facts = emailAccountFacts(db, accountId);
      if (
        facts.provider !== 'apple-mail' ||
        facts.generation !== generation ||
        !facts.nativeAccountId ||
        !facts.storeEpoch
      )
        return null;
      const stored = activeAppleMailStore(db, facts.storeEpoch);
      if (!stored) return null;
      const current = mailStoreBinding(deps.indexPath);
      if (stored.path !== current.path || stored.device !== current.device || stored.inode !== current.inode)
        return null;
      const native = {
        accountId,
        nativeAccountId: facts.nativeAccountId,
        storeEpoch: `${current.device}:${current.inode}`,
      };
      const crosswalk = await deps.automation.runMailCommand({ kind: 'probe-crosswalk', account: native }, signal);
      if (
        crosswalk.kind !== 'crosswalk' ||
        crosswalk.nativeAccountId !== native.nativeAccountId ||
        !crosswalk.emailAddresses.some((address) => address.toLowerCase() === facts.address.toLowerCase())
      )
        return null;
      const knownPath = (url: string) => mailboxPathFromUrl(native.nativeAccountId, url);
      const matchingRole = (role: 'drafts' | 'trash', urls: readonly string[]): string | null => {
        const rolePaths = crosswalk.rolePaths[role];
        if (rolePaths.length !== 1) return null;
        const path = rolePaths[0]!;
        const matches = urls.filter((url) => samePath(knownPath(url), path));
        if (matches.length !== 1 || crosswalk.mailboxes.filter((box) => samePath(box.path, path)).length !== 1)
          return null;
        return matches[0]!;
      };
      const drafts = matchingRole('drafts', appleMailRoleMailboxKeys(db, 'drafts', [accountId]));
      const urls = listEnvelopeMailboxUrls(current.path).filter((url) => {
        try {
          knownPath(url);
          return true;
        } catch {
          return false;
        }
      });
      const trash = matchingRole('trash', urls);
      if (!drafts || !trash || drafts === trash) return null;
      const final = emailAccountFacts(deps.db(), accountId);
      const store = mailStoreBinding(deps.indexPath);
      if (
        final.generation !== generation ||
        final.storeEpoch !== facts.storeEpoch ||
        store.path !== current.path ||
        store.device !== current.device ||
        store.inode !== current.inode
      )
        return null;
      return { ...native, draftsMailboxId: drafts, trashMailboxId: trash };
    } catch {
      return null;
    }
  };
  const resolveParent: NonNullable<MailWriterDeps['resolveParent']> = async (
    recordId,
    nativeMessageId,
    account,
    signal,
  ) => {
    if (signal.aborted) return null;
    const held = emailComposeTarget(deps.db(), recordId);
    if (
      !held ||
      held.payload.source !== 'apple-mail' ||
      held.provider !== 'apple-mail' ||
      held.accountId !== account.accountId ||
      held.isDraft ||
      held.payload.messageId !== nativeMessageId
    )
      return null;
    const facts = emailAccountFacts(deps.db(), held.accountId);
    if (held.generation !== facts.generation || facts.nativeAccountId !== account.nativeAccountId) return null;
    try {
      mailboxPathFromUrl(account.nativeAccountId, held.payload.mailboxKey);
    } catch {
      return null;
    }
    const sent = appleMailRoleMailboxKeys(deps.db(), 'sent', [held.accountId]);
    return {
      mailboxId: held.payload.mailboxKey,
      mailboxRole: sent.includes(held.payload.mailboxKey) ? 'sent' : 'received',
    };
  };
  const journal: MailWriterDeps['journal'] = async (stage, input, candidate, predecessor, movedBinding) => {
    const entry: NativeJournalEntry = {
      operationId: input.operationId,
      draftId: input.logicalDraftId,
      accountId: input.accountId,
      generation: input.generation,
      localRevision: input.localRevision,
      stage,
      candidate,
      predecessor,
      movedBinding: movedBinding ?? null,
      at: deps.now(),
    };
    persistNativeJournal(deps.db(), entry);
  };
  return { resolveAccount, resolveParent, journal };
}
