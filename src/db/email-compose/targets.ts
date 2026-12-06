import type { Db } from '../index';
import type { SourcePayloads } from '../../source/contract';
import type { MailProvider } from '../../shared/web/emailCompose';
import { getSourceRecord } from '../source/sourceRecords';
import { getSourceConnection } from '../source/sourceAccounts';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';

export type HeldEmailTarget = {
  recordId: string;
  accountId: string;
  provider: MailProvider;
  generation: number;
  isDraft: boolean;
  payload: SourcePayloads[MailProvider];
};

/** Exact effect preflight only; display reads remain in the readonly catalog. */
export function emailComposeTarget(db: Db, recordId: string): HeldEmailTarget | null {
  const record = getSourceRecord(db, recordId);
  if (!record || record.state !== 'live' || !['gmail', 'apple-mail', 'outlook-mail'].includes(record.kind)) return null;
  const connection = getSourceConnection(db, record.account_id);
  if (connection.enabled !== 1 || connection.phase !== 'idle') return null;
  const provider = record.kind as MailProvider;
  const stored = RETRIEVAL_REPOSITORIES[provider].readStored(db, record);
  if (!stored || stored.payload.source !== provider) return null;
  const payload = stored.payload as SourcePayloads[MailProvider];
  if (payload.source === 'outlook-mail' && !payload.folder.held) return null;
  const isDraft =
    payload.source === 'gmail'
      ? payload.labels.includes('DRAFT')
      : payload.source === 'outlook-mail'
        ? payload.isDraft
        : appleMailRoleMailboxKeys(db, 'drafts', [record.account_id]).includes(payload.mailboxKey);
  return { recordId, accountId: record.account_id, provider, generation: connection.generation, isDraft, payload };
}
