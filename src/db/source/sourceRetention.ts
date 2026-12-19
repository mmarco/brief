/**
 * Disconnect retention for every source (task 11.8 brought Apple Mail, Apple
 * Notes and Apple Contacts onto it). Store-wide Apple sources also advance
 * their control generation when they begin (RETENTION_POLICIES), and Apple
 * Contacts finishes only once the Contact projection has followed.
 *
 * Apple Calendar is a source whose accounts are disconnected
 * INDEPENDENTLY: each account is its own connection, so `beginSourceDisconnect` takes an optional account. Gmail and
 * Google Calendar share one Google credential and always go together; iMessage
 * has a single store account.
 *
 *   keep   ─▶ disable every account (generation++)             ─▶ records, files, checkpoints stay
 *   delete ─▶ disable + phase 'deleting'                       ─▶ bounded record removal
 *             ─▶ file cleanup ─▶ checkpoints/cutover reset ─▶ phase 'idle'
 *
 * Every step here is a short transaction; bulk removal runs page by page so the
 * backfill worker can do it off main. Registry tombstones keep the opaque ID and
 * native key (no text) so a reimport restores the same identities.
 */
import { randomUUID } from 'node:crypto';
import { deferSourceInvalidation } from '../../shared/node/sourceLifecycle';
import { retentionOperations, insertRetentionOperation, requireNoRetentionConflict } from './sourceRetentionOperations';
import type { Db } from '../index';
import { removeContactNameSuggestionEvidenceForRecords } from '../contacts/contactNameSuggestions';
import { getSourceConnection, setSourceEnabled, type SourceAccount } from './sourceAccounts';
import { forgetChatHiddenAccount } from '../chat/chatHiddenAccounts';
import { tombstoneRecords } from './sourceRepositoryHelpers';
import { gmailRepository } from '../gmail/gmail';
import { imessageRepository } from '../imessage/imessage';
import { googleCalendarRepository } from '../google/googleCalendar';
import { googleContactsRepository } from '../google/googleContactsRepository';
import { googleDriveRepository } from '../google/googleDriveRepository';
import { appleCalendarRepository } from '../apple/appleCalendar';
import { appleMailRepository } from '../apple/appleMail';
import { appleNotesRepository } from '../apple/appleNotes';
import { appleContactsRepository } from '../apple/appleContactsRepository';
import { whatsappRepository } from '../whatsapp/whatsapp';
import { slackRepository } from '../slack/slack';
import { obsidianRepository } from '../obsidian/obsidian';
import { outlookMailRepository } from '../outlook-mail/outlookMail';
import { teamsRepository } from '../teams/teamsRepository';
import { appleMailSourceAccounts, beginAppleMailDeletion, keepAppleMailData } from '../apple/appleMailAccounts';
import { appleNotesAccounts, keepAppleNotesData, startAppleNotesDisconnect } from '../apple/appleNotes';
import {
  appleContactsAccounts,
  beginAppleContactsDeletion,
  keepAppleContactsData,
} from '../apple/appleContactsLifecycle';
import { requireSource } from '../../source/contract';
import type { SourceRepository } from './sourceRepository';
import {
  accountRetainsRecords,
  dropAccountRecordVersions,
  PURGE_PAGE_LIMIT,
  purgeAccountRetainedPage,
  settleAccountRecordPurges,
} from './sourceRecordPurge';
import { hasRetainedVersionStore } from './sourceLifecycle';
import { deleteAccountReplyChannels } from '../contacts/contactReplyChannelStore';
import { clearSetAside } from './sourceSetAside';

/** Every source, on the one keep/delete Disconnect (the name predates Apple Mail, Notes and Contacts joining). */
export const MIGRATED_SOURCES = [
  'gmail',
  'imessage',
  'google-calendar',
  'google-contacts',
  'google-drive',
  'apple-calendar',
  'apple-mail',
  'apple-notes',
  'apple-contacts',
  'whatsapp',
  'obsidian',
  'slack',
  'outlook-mail',
  'teams',
] as const;
export type MigratedSource = (typeof MIGRATED_SOURCES)[number];
export type RetentionMode = 'keep' | 'delete';
const REPOSITORIES: Record<MigratedSource, SourceRepository> = {
  gmail: gmailRepository,
  imessage: imessageRepository,
  'google-calendar': googleCalendarRepository,
  'google-contacts': googleContactsRepository,
  'google-drive': googleDriveRepository,
  'apple-calendar': appleCalendarRepository,
  'apple-mail': appleMailRepository,
  'apple-notes': appleNotesRepository,
  'apple-contacts': appleContactsRepository,
  whatsapp: whatsappRepository,
  obsidian: obsidianRepository,
  slack: slackRepository,
  'outlook-mail': outlookMailRepository,
  teams: teamsRepository,
};
/**
 * Per-account state that is not a source record, reset when a deletion
 * completes: reimport state for Gmail and iMessage; Google Calendar's calendar
 * list and any series rows (it has no reimport). Static names only.
 *
 * `chat_unread_starts` is intentionally NOT listed for iMessage or WhatsApp (complete-uat-ws02-inbox-unread-attention
 * D3, user decision 2026-10-19): an account Delete keeps its unread start, so a reconnect of the same Messages store
 * or WhatsApp number never reseeds. The row holds only the account id, two instants and an origin code.
 */
const ACCOUNT_STATE_TABLES: Record<MigratedSource, readonly string[]> = {
  gmail: ['gmail_cutover_state', 'gmail_muted_threads', 'gmail_mute_state'],
  imessage: ['imessage_cutover_state'],
  'google-calendar': ['google_calendar_series', 'google_calendar_calendars'],
  'google-contacts': [
    'google_contacts_account_state',
    'contact_imported_group_members',
    'contact_imported_groups',
    'contact_imported_group_state',
  ],
  'google-drive': ['google_drive_account_state'],
  'apple-calendar': ['apple_calendar_series', 'apple_calendar_calendars', 'apple_calendar_account_state'],
  'apple-mail': ['apple_mail_cutover_state'],
  'apple-notes': ['apple_notes_cutover_state'],
  'apple-contacts': ['contact_imported_group_members', 'contact_imported_groups', 'contact_imported_group_state'],
  // The store binding goes with the helper store at release; coverage resets here.
  whatsapp: ['whatsapp_chat_coverage', 'whatsapp_account_coverage'],
  // The file list and walk coverage; the vault binding stays, so a reconnect finds its vault.
  obsidian: ['obsidian_files', 'obsidian_account_state'],
  // The store binding (slack_accounts) goes with the helper store at release (D121);
  // a deletion also resets the catalog, the selection, thread states and VIPs, read again at the next sign-in.
  slack: ['slack_conversations', 'slack_threads', 'slack_vip_users'],
  // The import window state and the folder tree with its delta links; the Microsoft account rows stay with the sign-in.
  'outlook-mail': ['outlook_mail_account_state', 'outlook_mail_folders'],
  // The conversations (with their members, choices and attention rules), the walk cursors, the send journal, the
  // import settings and the import phase; the Microsoft account rows stay with the sign-in.
  teams: ['teams_conversations', 'teams_checkpoints', 'teams_attempts', 'teams_import_settings', 'teams_account_state'],
};

/** What a source adds to the shared stages. Every hook runs inside that stage's transaction. */
interface RetentionPolicy {
  /**
   * Replaces the default begin. Apple Mail and Notes read one local store:
   * they also advance its control generation, fencing a store-wide walk in
   * flight, and refuse an account whose earlier deletion is unfinished.
   */
  begin?(db: Db, mode: RetentionMode, accountId?: string): string[];
  /**
   * The source's Disconnect always covers the whole source and names no account (Apple Contacts). A group Disconnect
   * of 1 account key (the 4 Apple sources of 1 Apple Account, D12) reaches it only while that key's account is its
   * only account.
   */
  wholeSource?: true;
  /** Refuses to finish until derived data has followed the deletion. */
  readyToFinish?(db: Db, accountId: string): void;
  /** Extra writes when an account's deletion completes. */
  finish?(db: Db, accountId: string): void;
  /** Deletions journaled beyond the phase (awaiting settle), adopted as phase 'deleting' at boot. */
  adoptLegacy?(db: Db): void;
  /** Whether a finished deletion still awaits its settle stage. */
  settling?(db: Db): boolean;
}
const ids = (accounts: readonly { id: string }[], accountId?: string): string[] => {
  const targets = accountId === undefined ? accounts : accounts.filter((a) => a.id === accountId);
  requireSource(accountId === undefined || targets.length === 1, 'unknown-account');
  return targets.map((a) => a.id);
};
const noneDeleting = (db: Db, source: MigratedSource): boolean => deletingAccounts(db, source).length === 0;
const RETENTION_POLICIES: Partial<Record<MigratedSource, RetentionPolicy>> = {
  'apple-mail': {
    begin(db, mode, accountId) {
      if (mode === 'keep') keepAppleMailData(db, accountId);
      else beginAppleMailDeletion(db, accountId);
      return ids(appleMailSourceAccounts(db), accountId);
    },
    // The store's pending-deletion row (beginAppleMailDeletion writes it) goes once no account is deleting.
    finish(db) {
      if (noneDeleting(db, 'apple-mail')) db.prepare('DELETE FROM apple_mail_disconnect_pending').run();
    },
  },
  'apple-notes': {
    begin(db, mode, accountId) {
      if (mode === 'keep') keepAppleNotesData(db, accountId);
      else startAppleNotesDisconnect(db, accountId);
      return ids(appleNotesAccounts(db), accountId);
    },
    finish(db) {
      if (noneDeleting(db, 'apple-notes')) db.prepare('DELETE FROM apple_notes_disconnect_pending').run();
    },
  },
  'apple-contacts': {
    wholeSource: true,
    begin(db, mode, accountId) {
      requireSource(accountId === undefined, 'unsupported-account-target');
      if (mode === 'keep') keepAppleContactsData(db);
      else beginAppleContactsDeletion(db);
      return appleContactsAccounts(db).map((a) => a.id);
    },
    // The cleanup journal stays pending through finish: the Contact projection
    // takes work only from idle accounts, so the settle stage runs after finish
    // and clears the journal once the deleted cards' associations are gone.
    settling: (db) =>
      !!db.prepare("SELECT 1 FROM apple_contacts_account_state WHERE cleanup_phase<>'idle' LIMIT 1").get(),
    // A deletion whose settle stage has not finished (this build, or an older
    // one that kept only this journal) is adopted again, so boot replays it.
    adoptLegacy(db) {
      db.prepare(
        `UPDATE source_connections SET phase='deleting' WHERE enabled=0 AND phase='idle' AND account_id IN
        (SELECT account_id FROM apple_contacts_account_state WHERE cleanup_phase<>'idle')`,
      ).run();
    },
  },
};

export function isMigratedSource(value: unknown): value is MigratedSource {
  return typeof value === 'string' && (MIGRATED_SOURCES as readonly string[]).includes(value);
}
export function isRetentionMode(value: unknown): value is RetentionMode {
  return value === 'keep' || value === 'delete';
}
export function migratedAccounts(db: Db, source: MigratedSource): SourceAccount[] {
  return db.prepare('SELECT * FROM source_accounts WHERE source=? ORDER BY account_key').all(source) as SourceAccount[];
}

/**
 * Stop acquisition before anything else runs: for every account of the source,
 * or for one account when the caller names it (Apple Calendar, whose accounts
 * are independent). Delete mode also marks those accounts deleting, so a
 * crash between here and the cleanup resumes it at the next launch.
 */
export function beginSourceDisconnect(
  db: Db,
  source: MigratedSource,
  mode: RetentionMode,
  accountId?: string,
): string[] {
  requireSource(isMigratedSource(source) && isRetentionMode(mode), 'invalid-retention-request');
  const own = RETENTION_POLICIES[source]?.begin;
  if (own) return own(db, mode, accountId);
  return db
    .transaction(() => {
      const all = migratedAccounts(db, source);
      const targets = accountId === undefined ? all : all.filter((a) => a.id === accountId);
      requireSource(targets.length > 0 || accountId === undefined, 'unknown-account');
      const ids: string[] = [];
      for (const account of targets) {
        setSourceEnabled(db, account.id, false);
        if (mode === 'delete')
          db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
        ids.push(account.id);
      }
      return ids;
    })
    .immediate();
}

/**
 * Purge up to `limit` (at most 50, PURGE_PAGE_LIMIT) records of one deleting account; returns how many went, 0 when
 * none of the account's imported data remains. Live records first (repository removal, registry tombstone, their
 * versions), then, through the local purge owner, records retained Deleted at source (typed rows and owned files)
 * and every remaining version and lifecycle row of the account (retain-deleted-source-records). An individually
 * purged record keeps its content-free Deleted from Brief status and its suppression.
 * gstack-shortcut(dec-079fc09a-f23a-4e98-b4ac-1a22378cb35f): 8/10; the
 * registry keeps each deleted record's opaque ID and native key (a Gmail
 * message ID or an iMessage GUID, never text) so a reimport restores the same
 * identities for future references and citations. Upgrade if deletion must
 * also forget which messages existed. Fix: purge a fully deleted account's
 * tombstones once increment 13 defines what references must survive a delete.
 */
export function removeSourceRecordsPage(
  db: Db,
  source: MigratedSource,
  accountId: string,
  limit = PURGE_PAGE_LIMIT,
): number {
  const repo = REPOSITORIES[source];
  return db
    .transaction(() => {
      const connection = getSourceConnection(db, accountId);
      requireSource(!connection.enabled && connection.phase === 'deleting', 'deletion-not-pending');
      const n = Math.min(PURGE_PAGE_LIMIT, Math.max(1, limit));
      const records = repo.enumerateScope(db, accountId, { kind: 'account' }, '', n);
      if (!records.length) return purgeAccountRetainedPage(db, repo, accountId, connection.generation, n);
      tombstoneRecords(db, repo, records, connection.generation);
      dropAccountRecordVersions(db, records);
      removeContactNameSuggestionEvidenceForRecords(
        db,
        records.map((record) => record.id),
      );
      return records.length;
    })
    .immediate();
}
/** Every record of the account, page by page. Used in-process and by the worker. */
export function removeSourceRecords(db: Db, source: MigratedSource, accountId: string, signal?: AbortSignal): number {
  let total = 0;
  for (
    let n = removeSourceRecordsPage(db, source, accountId);
    n > 0;
    n = removeSourceRecordsPage(db, source, accountId)
  ) {
    total += n;
    signal?.throwIfAborted();
  }
  return total;
}
/** Records and files are gone: reset ingestion progress and return the account to idle. */
export function finishSourceAccountDeletion(db: Db, source: MigratedSource, accountId: string): void {
  db.transaction(() => {
    const connection = getSourceConnection(db, accountId);
    requireSource(!connection.enabled && connection.phase === 'deleting', 'deletion-not-pending');
    requireSource(
      !REPOSITORIES[source].enumerateScope(db, accountId, { kind: 'account' }, '', 1).length &&
        !accountRetainsRecords(db, accountId),
      'records-remain',
    );
    RETENTION_POLICIES[source]?.readyToFinish?.(db, accountId);
    settleAccountRecordPurges(db, accountId);
    db.prepare('DELETE FROM source_checkpoints WHERE account_id=?').run(accountId);
    db.prepare('DELETE FROM source_batch_receipts WHERE account_id=?').run(accountId);
    // The account row stays, so its set-aside items go here (make-source-imports-resilient D5).
    clearSetAside(db, accountId);
    for (const table of ACCOUNT_STATE_TABLES[source])
      db.prepare(`DELETE FROM ${table} WHERE account_id=?`).run(accountId);
    // Every Contact's reply-box choice of this account, with the draft it named (add-contact-ask-and-reply D148).
    deleteAccountReplyChannels(db, accountId);
    // The account's hidden choice in Chat: a reconnect reuses this id and must show (fix-chat-hidden-accounts).
    forgetChatHiddenAccount(db, accountId);
    db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(accountId);
    RETENTION_POLICIES[source]?.finish?.(db, accountId);
  }).immediate();
}
/** Boot: adopt deletions an older build journaled another way, so the shared replay finishes them. */
export function adoptLegacyDeletions(db: Db): void {
  db.transaction(() => {
    for (const source of MIGRATED_SOURCES) RETENTION_POLICIES[source]?.adoptLegacy?.(db);
  }).immediate();
}
export function deletingAccounts(db: Db, source: MigratedSource): string[] {
  return (
    db
      .prepare(
        "SELECT a.id FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.source=? AND c.phase='deleting' ORDER BY a.id",
      )
      .all(source) as { id: string }[]
  ).map((r) => r.id);
}
export function sourceDeletionPending(db: Db, source: MigratedSource): boolean {
  return deletingAccounts(db, source).length > 0 || !!RETENTION_POLICIES[source]?.settling?.(db);
}
/** Imported data a disconnected source still holds: its live source records, or records it retains Deleted at source. */
export function retainedSourceData(db: Db, source: MigratedSource): boolean {
  if (
    db
      .prepare(
        "SELECT 1 FROM source_records r JOIN source_accounts a ON a.id=r.account_id WHERE a.source=? AND r.state='live' LIMIT 1",
      )
      .get(source)
  )
    return true;
  return (
    hasRetainedVersionStore(db) &&
    !!db
      .prepare(
        "SELECT 1 FROM source_record_lifecycle l JOIN source_accounts a ON a.id=l.account_id WHERE a.source=? AND l.state IN ('deleted-at-source','access-lost') LIMIT 1",
      )
      .get(source)
  );
}

/** One durable acceptance boundary, including source-specific control fences. */
/**
 * What a Disconnect covers: every account (none named), one account of one
 * source (`accountId`, Apple Calendar/Mail/Notes and later Google deletions),
 * or one Google account across the Google group (`{ accountKey }`,
 * add-multiple-google-accounts).
 */
export type RetentionTarget = string | { accountKey: string };

export function acceptSourceRetention(
  db: Db,
  sources: readonly MigratedSource[],
  mode: RetentionMode,
  target?: RetentionTarget,
): string {
  requireSource(sources.length > 0 && new Set(sources).size === sources.length, 'invalid-retention-source');
  const accountId = typeof target === 'string' ? target : undefined;
  const accountKey = typeof target === 'object' ? target.accountKey : undefined;
  requireSource(sources.length === 1 || accountId === undefined, 'unsupported-account-target');
  const operationId = randomUUID();
  deferSourceInvalidation(db, () =>
    db
      .transaction(() => {
        for (const source of sources) requireNoRetentionConflict(db, source, accountId, accountKey);
        if (accountKey !== undefined) {
          // One Google account: each member's own account under that key, or none
          // (a Calendar-only account has no Gmail account). The journal row is
          // still written, so the group's credential release knows its key.
          const members = sources.map((source) => ({
            source,
            account: migratedAccounts(db, source).find((a) => a.account_key === accountKey),
          }));
          requireSource(
            members.some((m) => m.account),
            'invalid-retention-scope',
          );
          for (const { source, account } of members) {
            // A whole-source Disconnect names no account: allowed when the key's account is the source's only one.
            const only = RETENTION_POLICIES[source]?.wholeSource && migratedAccounts(db, source).length === 1;
            const accountIds = account
              ? beginSourceDisconnect(db, source, mode, only ? undefined : account.id).sort()
              : [];
            insertRetentionOperation(db, {
              operationId,
              source,
              mode,
              accountIds,
              allAccounts: false,
              stage: 'release',
              errorCode: null,
            });
          }
          return;
        }
        for (const source of sources) {
          const accountIds = beginSourceDisconnect(db, source, mode, accountId).sort();
          insertRetentionOperation(db, {
            operationId,
            source,
            mode,
            accountIds,
            allAccounts: accountId === undefined,
            stage: 'release',
            errorCode: null,
          });
        }
      })
      .immediate(),
  );
  return operationId;
}
/** Adopt only scopes whose old deletion journals establish intent. Never infer
 * keep or whole-Google-group intent from a disabled account. */
export function adoptRetentionOperations(db: Db): void {
  db.transaction(() => {
    adoptLegacyDeletions(db);
    const existing = retentionOperations(db);
    for (const source of MIGRATED_SOURCES) {
      const accountIds = deletingAccounts(db, source).filter(
        (id) => !existing.some((op) => op.source === source && op.accountIds.includes(id)),
      );
      if (accountIds.length)
        insertRetentionOperation(db, {
          operationId: randomUUID(),
          source,
          mode: 'delete',
          accountIds,
          allAccounts: false,
          stage: 'release',
          errorCode: null,
        });
    }
  }).immediate();
}
