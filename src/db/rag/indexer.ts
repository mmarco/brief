/**
 * Indexing: a port of sqlite-rag-mcp `indexer.py` onto Brief's source records
 * (UPSTREAM.md differences 1, 2 and 6). Each eligible record becomes one
 * document whose chunks feed both FTS5 and vec0. Runs in the retrieval worker.
 */
import { stmt } from '../statements';
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import type { RetrievalRead, RetrievalIdentifier } from '../../shared/web/sourceRetrieval';
import { isAllDayMetadata } from '../../shared/web/sourceRetrieval';
import type { SourceRecord } from '../source/sourceRecords';
import {
  readProvenancedRetrievalSource,
  RETRIEVAL_REPOSITORIES,
  sourceEligibleSql,
  type ProvenancedRetrievalRead,
} from '../source/sourceRetrieval';
import {
  enqueueProjection,
  ensureProjectionTarget,
  enumerateAccounts,
  getProjectionTarget,
  invalidateProjection,
  type AccountEnumeration,
} from '../source/sourceProjection';
import { replaySourceProjection, type SourceProjector } from '../source/sourceProjector';
import { hasRetainedVersionStore } from '../source/sourceVersions';
import { getSourceLifecycle } from '../source/sourceLifecycle';
import { requireSource } from '../../source/contract';
import { split } from './chunker';
import { replyThreadOf, threadOf } from '../threads';
import { assertNever } from '../../shared/web/assertNever';

export const RAG_TARGET = 'rag';
export const RAG_RECIPE = 'rag-v1';

/** A record's participants and searchable metadata fields (the one owner, moved from the keyword index). */
export function indexFields(read: RetrievalRead): {
  participants: string;
  metadata: string;
  identifiers: RetrievalIdentifier[];
} {
  const m = read.metadata;
  const identifiers = 'participants' in m ? m.participants : 'identifiers' in m ? m.identifiers : [];
  // A Slack handle (`slack:<team>:<user>`) is an identity, not words anyone reads or types: Slack parties are
  // indexed by name, as a mention renders them. Addresses and numbers stay, so they can be searched as written.
  const participants = identifiers
    .flatMap((p) => (m.source === 'slack' && p.kind === 'handle' ? [p.name ?? ''] : [p.name ?? '', p.value]))
    .filter(Boolean)
    .join('\n');
  let fields: string[];
  switch (m.source) {
    case 'gmail':
      fields = m.labels;
      break;
    case 'outlook-mail':
      fields = [m.folder];
      break;
    case 'apple-mail':
      fields = [m.mailbox];
      break;
    case 'imessage':
      fields = [m.chatName, m.chatIdentifier];
      break;
    case 'whatsapp':
    case 'teams':
      fields = [m.chatName];
      break;
    case 'apple-notes':
      fields = [m.folder ?? ''];
      break;
    // No context and no absolute path: a relabel never changes the indexed text (D100).
    case 'obsidian':
      fields = [m.vault, m.folder, ...m.tags.map((t) => `#${t}`), ...m.properties.map((p) => `${p.name}: ${p.value}`)];
      break;
    case 'apple-calendar':
    case 'google-calendar':
      fields = [m.calendar, m.location ?? ''];
      break;
    // Folder titles are indexed through their own records. A child's parent
    // title can change without a child revision, so indexing it here would
    // leave stale matches until the child itself changes.
    case 'google-drive':
      fields = [m.mimeType, m.description ?? '', ...m.ownerNames, ...m.ownerEmails];
      break;
    case 'apple-contacts':
    case 'google-contacts':
      fields = [m.displayName, ...m.fields];
      break;
    case 'slack':
      fields = m.record === 'message' ? [m.chatName] : [m.displayName, ...m.fields];
      break;
    default:
      return assertNever(m);
  }
  return { participants, metadata: fields.filter(Boolean).join('\n'), identifiers };
}

/** The record's title, or its card name or chat name when it has none. */
export function documentTitle(read: RetrievalRead): string {
  if (read.title) return read.title;
  const m = read.metadata;
  switch (m.source) {
    case 'apple-contacts':
    case 'google-contacts':
      return m.displayName;
    case 'imessage':
    case 'whatsapp':
    case 'teams':
      return m.chatName;
    case 'slack':
      // A profile without a real name is titled by the name it shows (display only; it never names a Contact).
      return m.record === 'message' ? m.chatName : m.displayName || m.fields[0] || '';
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'apple-notes':
    case 'apple-calendar':
    case 'google-calendar':
    case 'google-drive':
    case 'obsidian':
      return '';
    default:
      return assertNever(m);
  }
}

/**
 * The indexed text: title, body (or preview when no body is available),
 * participants and metadata, as blank-line-separated paragraphs so the
 * chunker keeps them apart. Only sanitized reader fields, never a raw payload.
 */
export function documentText(read: RetrievalRead): string {
  const fields = indexFields(read);
  return [documentTitle(read), read.body || read.preview, fields.participants, fields.metadata]
    .filter((part) => part.trim())
    .join('\n\n');
}

/** upstream: indexer.py `_sha256` */
export const textHash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

interface Output {
  read: ProvenancedRetrievalRead;
  epoch: number;
  title: string;
  hash: string;
  chunks: string[];
}
/**
 * The one read a document is built from: the sanitized record (a retained Deleted at source record's last acquired
 * version, labelled) and the account's label epoch, in one transaction.
 */
interface Read {
  read: ProvenancedRetrievalRead;
  epoch: number;
}

/** The record's lifecycle epoch and current version now: a document is published only for the ones it was read at. */
function lifecycleFence(db: Db, recordId: string): { epoch: number; version: string | null } {
  // A migration fixture held below 079 has no lifecycle: every record is current, unversioned.
  if (!hasRetainedVersionStore(db)) return { epoch: 0, version: null };
  const row = stmt(db, 'SELECT epoch,current_version_id FROM source_record_lifecycle WHERE record_id=?').get(
    recordId,
  ) as { epoch: number; current_version_id: string | null } | undefined;
  return { epoch: row?.epoch ?? 0, version: row?.current_version_id ?? null };
}

export function ragProjector(now: () => number = Date.now): SourceProjector<Read | null> {
  /**
   * Retrieval eligibility (sourceEligibleSql 'retrieval'): a current record, or one retained Deleted at source, whose
   * document is its last acquired version. A purged record, a pre-upgrade tombstone, an excluded or removed note
   * without proof, an unheld Outlook message and a WhatsApp tombstone with nothing retained produce no document.
   */
  const read = (db: Db, record: SourceRecord): Read | null => {
    if (
      !stmt(
        db,
        `SELECT 1 FROM source_records r JOIN source_connections c ON c.account_id=r.account_id WHERE r.id=? AND ${sourceEligibleSql('r', 'c', 'retrieval', db)}`,
      ).get(record.id)
    )
      return null;
    const value = readProvenancedRetrievalSource(db, record);
    // Deleted at source with nothing retained, its registry row still live (a WhatsApp tombstone): no read can ever
    // succeed, so the document is withdrawn instead of the work being retried.
    if (!value && getSourceLifecycle(db, record.id)?.state === 'deleted-at-source') return null;
    requireSource(value, 'missing-source');
    const state = db.prepare('SELECT metadata_epoch FROM rag_account_state WHERE account_id=?').get(value.accountId) as
      { metadata_epoch: number } | undefined;
    requireSource(state, 'rag-account-missing');
    return { read: value, epoch: state.metadata_epoch };
  };
  return {
    id: RAG_TARGET,
    recipe: RAG_RECIPE,
    read,
    // A source deletion tombstones the registry; a record retained Deleted at source keeps its retained document.
    readDeleted: read,
    async compute(value): Promise<Output | null> {
      if (value === null) return null;
      const { read, epoch } = value;
      const text = documentText(read);
      return { read, epoch, title: documentTitle(read), hash: textHash(text), chunks: split(text) };
    },
    publish(own, unknownOutput, work) {
      if (unknownOutput === null) {
        own.prepare('DELETE FROM rag_documents WHERE record_id=?').run(work.record_id);
        return;
      }
      // Output comes only from compute above, never over IPC.
      const { read, epoch, title, hash, chunks } = unknownOutput as Output;
      // A lifecycle transition (a deletion, a restoration, a purge) or a newer version since the read makes this
      // output stale even at the same registry revision; the retry reads the record again.
      const fence = lifecycleFence(own, read.recordId);
      requireSource(
        fence.epoch === read.sourceStatus.epoch && fence.version === (read.version?.versionId ?? null),
        'stale-rag-lifecycle',
      );
      // A label renamed since compute makes this text stale; the retry reads it again.
      const state = own
        .prepare('SELECT metadata_epoch FROM rag_account_state WHERE account_id=?')
        .get(read.accountId) as { metadata_epoch: number } | undefined;
      requireSource(state?.metadata_epoch === epoch, 'stale-rag-metadata');
      const prior = own.prepare('SELECT text_hash FROM rag_documents WHERE record_id=?').get(read.recordId) as
        { text_hash: string } | undefined;
      // An all-day occurrence's timestamp is its date key, never an instant (fix-all-day-calendar-dates).
      const allDay = isAllDayMetadata(read.metadata) ? 1 : 0;
      // The thread and the Slack reply chain are written on both paths, so a replay of unchanged text fills them (migrations 054, 059).
      const thread = threadOf(read);
      const fields = [
        read.accountId,
        read.source,
        read.revision,
        title,
        hash,
        read.timestamp,
        allDay,
        read.context,
        read.bodyStatus,
        now(),
        thread?.key ?? null,
        thread?.name ?? null,
        replyThreadOf(read),
        read.version?.versionId ?? null,
        read.sourceStatus.epoch,
      ];
      if (prior?.text_hash === hash) {
        // Unchanged text (upstream's sha256 skip): chunks and vectors stay as they are.
        own
          .prepare(
            'UPDATE rag_documents SET account_id=?,kind=?,revision=?,title=?,text_hash=?,timestamp=?,all_day=?,context=?,body_status=?,indexed_at=?,thread_key=?,thread_name=?,reply_thread_key=?,version_id=?,lifecycle_epoch=? WHERE record_id=?',
          )
          .run(...fields, read.recordId);
        return;
      }
      // One transaction replaces the whole chunk set; triggers keep FTS and the vec journal in step.
      own.prepare('DELETE FROM rag_chunks WHERE record_id=?').run(read.recordId);
      own
        .prepare(
          `INSERT INTO rag_documents(account_id,kind,revision,title,text_hash,timestamp,all_day,context,body_status,indexed_at,thread_key,thread_name,reply_thread_key,version_id,lifecycle_epoch,record_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(record_id) DO UPDATE SET account_id=excluded.account_id,kind=excluded.kind,revision=excluded.revision,title=excluded.title,text_hash=excluded.text_hash,
        timestamp=excluded.timestamp,all_day=excluded.all_day,context=excluded.context,body_status=excluded.body_status,indexed_at=excluded.indexed_at,
        thread_key=excluded.thread_key,thread_name=excluded.thread_name,reply_thread_key=excluded.reply_thread_key,
        version_id=excluded.version_id,lifecycle_epoch=excluded.lifecycle_epoch`,
        )
        .run(...fields, read.recordId);
      const insert = own.prepare('INSERT INTO rag_chunks(record_id,seq,text) VALUES(?,?,?)');
      chunks.forEach((chunk, seq) => insert.run(read.recordId, seq, chunk));
    },
  };
}

/**
 * The rag index's per-account progress (migration 030): a new or reconnected
 * account, or a label change that alters every record's text, resets its row
 * through triggers, and the account is walked again.
 */
const RAG_ACCOUNTS: AccountEnumeration = {
  next(db) {
    const row = db
      .prepare(
        'SELECT account_id,generation,after_id FROM rag_account_state WHERE enumerated=0 ORDER BY account_id LIMIT 1',
      )
      .get() as { account_id: string; generation: number; after_id: string } | undefined;
    return row && { accountId: row.account_id, generation: row.generation, after: row.after_id };
  },
  advance(db, account, after, done) {
    db.prepare('UPDATE rag_account_state SET after_id=?,enumerated=? WHERE account_id=?').run(
      after,
      Number(done),
      account.accountId,
    );
  },
};
/** One bounded page of per-account enumeration (the shared mechanism). Returns whether an account was still enumerating. */
export function enumerateRagAccounts(db: Db, limit = 100): boolean {
  return enumerateAccounts(db, RAG_TARGET, RAG_ACCOUNTS, limit);
}

/**
 * Bounded, wrapping check that every live record has a current document, so a
 * lost queue row never leaves a record unsearchable. Its cursor is its own,
 * `repair_after_id` (migration 036); enumeration never moves it.
 */
export function repairRagCoverage(db: Db, limit = 100): void {
  db.transaction(() => {
    const target = getProjectionTarget(db, RAG_TARGET);
    const rows = db
      .prepare(
        `SELECT r.*,c.generation,(${sourceEligibleSql('r', 'c', 'retrieval', db)}) eligible FROM source_records r JOIN source_connections c ON c.account_id=r.account_id
      WHERE r.id>? ORDER BY r.id LIMIT ?`,
      )
      .all(target.repair_after_id, limit) as Array<SourceRecord & { generation: number; eligible: number }>;
    const document = db.prepare('SELECT revision FROM rag_documents WHERE record_id=?');
    for (const row of rows) {
      const indexed = document.get(row.id) as { revision: number } | undefined;
      // Existing bounded coverage repair also retires legacy tombstone projections.
      // An excluded record with no document needs no repeated cleanup work.
      if ((row.eligible && indexed?.revision !== row.revision) || (!row.eligible && indexed))
        enqueueProjection(db, row, row.generation, target);
    }
    db.prepare('UPDATE source_projection_targets SET repair_after_id=? WHERE id=?').run(
      rows.length < limit ? '' : rows.at(-1)!.id,
      RAG_TARGET,
    );
  }).immediate();
}

/** One background indexing step: enumerate, repair, then replay a bounded budget of queued work. */
export async function stepRagIndex(db: Db, signal?: AbortSignal): Promise<void> {
  ensureProjectionTarget(db, RAG_TARGET, RAG_RECIPE);
  enumerateRagAccounts(db);
  repairRagCoverage(db);
  await replaySourceProjection(
    db,
    RETRIEVAL_REPOSITORIES,
    ragProjector(),
    { maxAttempts: 5, delayMs: 1000, maxDelayMs: 60_000, budget: 100, now: Date.now },
    signal,
  );
}

/** Clears only the derived index (documents, chunks, FTS; vectors via the journal) and re-enumerates every account. */
export function rebuildRagIndex(db: Db): void {
  ensureProjectionTarget(db, RAG_TARGET, RAG_RECIPE);
  invalidateProjection(db, RAG_TARGET, RAG_RECIPE, (own) => {
    own.prepare('DELETE FROM rag_documents').run();
    own.prepare("UPDATE rag_account_state SET after_id='',enumerated=0").run();
  });
}

/** Whether indexing still has work: queued records or unenumerated accounts. */
export function ragIndexing(db: Db): boolean {
  return (
    !!db
      .prepare("SELECT 1 FROM source_projection_work WHERE target_id=? AND state='pending' LIMIT 1")
      .get(RAG_TARGET) || !!db.prepare('SELECT 1 FROM rag_account_state WHERE enumerated=0 LIMIT 1').get()
  );
}
