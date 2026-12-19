/**
 * The import of one conversation after a send from Brief (messaging-polish D6). Each send owner in main calls
 * `requestConversationImport` after the first part of a send is dispatched; the renderer never requests imports. The
 * request goes to the one source sync scheduler at manual priority, so it waits for, or joins, the account's run and
 * never runs beside it. Repeated sends to one conversation coalesce into one pending entry there.
 */
import type { Db } from '../db/index';
import { getSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import { slackConversation, slackSelectionConfirmed } from '../db/slack/slackConversations';
import { getTeamsImportSettings } from '../db/teams/teamsImportSettings';
import { chatKindOf, recordJid } from '../connectors/whatsapp/browser/shapes';
import type { SourceKind } from '../source/contract';
import { describeSyncError } from './sourceSyncErrors';
import { SOURCE_SYNC_LANE, type SyncScope, type SyncTrigger } from './sourceSyncScheduler';

export interface ConversationImportInput {
  accountId: string;
  /** The account generation the send ran under: a request of another generation is dropped. */
  generation: number;
  source: SourceKind;
  nativeConversationId: string;
}

/** What main gives this owner: the database, the scheduler's request and the source's execution key. */
export interface ConversationImportPort {
  db(): Db | null | undefined;
  request(trigger: SyncTrigger): void;
  executionKey(source: SourceKind, accountId: string): string;
}

let port: ConversationImportPort | null = null;

/** Main installs the port once the scheduler exists; null removes it (tests, quit). */
export function installConversationImport(next: ConversationImportPort | null): void {
  port = next;
}

/**
 * The run that imports the conversation: a scope of that one conversation, `undefined` for the ordinary check of a
 * source without a per-conversation read, or null when the account's import selection excludes the conversation.
 */
function importScope(db: Db, input: ConversationImportInput, accountKey: string): SyncScope | undefined | null {
  switch (input.source) {
    case 'whatsapp': {
      // WhatsApp imports every direct and group chat; a status, broadcast or newsletter chat is never imported.
      const jid = recordJid(input.nativeConversationId);
      return chatKindOf(jid) === 'skip' ? null : { conversations: [jid] };
    }
    case 'slack': {
      const row = slackConversation(db, input.accountId, input.nativeConversationId);
      const selected =
        slackSelectionConfirmed(db, input.accountId) && row?.selected === 1 && row.unavailable_at === null;
      return selected ? { conversations: [input.nativeConversationId] } : null;
    }
    case 'teams':
      return getTeamsImportSettings(db, accountKey).selected.includes(input.nativeConversationId) ? undefined : null;
    case 'imessage':
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
      // No per-conversation read: the ordinary incremental check.
      return undefined;
    default:
      return null;
  }
}

/** Request an immediate import of one conversation after a dispatched send. Never throws: a send's result stands. */
export function requestConversationImport(input: ConversationImportInput): void {
  const current = port;
  const db = current?.db();
  if (!current || !db) return;
  try {
    const account = getSourceAccount(db, input.accountId);
    if (account.source !== input.source) return;
    const connection = getSourceConnection(db, input.accountId);
    if (connection.enabled !== 1 || connection.generation !== input.generation) return;
    const scope = importScope(db, input, account.account_key);
    if (scope === null) return;
    current.request({
      accountId: input.accountId,
      executionKey: current.executionKey(input.source, input.accountId),
      lane: SOURCE_SYNC_LANE[input.source],
      generation: input.generation,
      priority: 'manual',
      ...(scope ? { scope } : {}),
    });
  } catch (error) {
    // Codes only: a database error may carry paths or record text.
    console.warn('[source-sync] conversation import not requested', describeSyncError(error));
  }
}
