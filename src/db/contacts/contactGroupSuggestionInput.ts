/**
 * The bounded evidence of one Group suggestion run (refresh-people-and-suggest-groups D4). A readonly selector: it reads
 * held records through their existing owners and writes nothing, fetches nothing and reads no attachment. Code chooses
 * and bounds the evidence before the model interprets it.
 *
 * Selection: current eligible held mail and messages of the last 90 local calendar days from the 6 sources, from
 * enabled accounts, never drafts or Slack system messages, each with at least one unambiguous person party. The 50 most
 * recent conversations are taken, then their newest records round-robin, so one large conversation cannot use the whole
 * input. Each record's text is bounded per record and in total. The 50 most frequent people become the candidates.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import { getSourceRecord } from '../source/sourceRecords';
import { readRetrievalSource, sourceEligibleSql } from '../source/sourceRetrieval';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE, inboxIdentitySql, sourceHeldWhere } from '../inbox/inboxIdentity';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';
import { contactKindSql } from './contactEntityKind';
import { contactHiddenSql } from './contactProfiles';
import { contactRecognitionOf } from './contactRecognition';
import { partyOfContactSql, HOLDERS } from './contactRelations';
import {
  GROUP_SUGGESTION_LIMITS as LIMITS,
  GROUP_SUGGESTION_SOURCES,
  type GroupSuggestionCandidate,
  type GroupSuggestionInput,
  type GroupSuggestionRecord,
  type GroupSuggestionSource,
} from '../../shared/web/contactGroupSuggestions';

export { GROUP_SUGGESTION_LIMITS } from '../../shared/web/contactGroupSuggestions';

/** The start of the local calendar day `days - 1` days before `now`'s. */
export function groupSuggestionWindowStart(now: number, days: number = LIMITS.windowDays): number {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return start.getTime();
}

interface Conversation {
  source: GroupSuggestionSource;
  account: string;
  identity: string;
  last: number;
  count: number;
}

/**
 * SQL: record `record` of connection `connection` can be Group suggestion evidence: current and eligible, from an
 * enabled account, and neither deleted at source nor accepted for deletion from Brief (a purge in progress).
 */
export function groupEvidenceEligibleSql(record: string, connection: string, db: Db): string {
  return `${sourceEligibleSql(record, connection, 'active', db)} AND ${connection}.enabled=1
    AND NOT EXISTS(SELECT 1 FROM source_record_lifecycle gl WHERE gl.record_id=${record}.id AND gl.state<>'current')`;
}

/** SQL: record `r` has a party who is exactly one visible person Contact (no shared identity). */
function personPartySql(db: Db): string {
  return `EXISTS(SELECT 1 FROM source_participant_identifiers gp JOIN ${HOLDERS} gh ON ${partyOfContactSql('gp', 'gh', null)}
    JOIN contacts gc ON gc.id=gh.contact_id
    WHERE gp.record_id=r.id AND gp.source_revision=r.revision AND gh.shared=0
      AND NOT EXISTS(SELECT 1 FROM ${HOLDERS} gx WHERE gx.identity_kind=gh.identity_kind AND gx.identity_value=gh.identity_value AND gx.contact_id<>gh.contact_id)
      AND ${contactKindSql('gc', db)}='person' AND NOT ${contactHiddenSql('gc')})`;
}

/** The eligible held rows of one source in the window: the FROM and WHERE every read here shares. */
function eligibleRows(db: Db, source: GroupSuggestionSource, drafts: readonly string[]): string {
  const draft =
    source === 'gmail' || source === 'outlook-mail'
      ? ' AND m.provider_draft=0'
      : source === 'apple-mail' && drafts.length
        ? ` AND m.mailbox_key NOT IN (${drafts.map((d) => `'${d.replace(/'/g, "''")}'`).join(',')})`
        : '';
  return `FROM ${INBOX_TABLE[source]} m
    JOIN source_records r ON r.id=m.record_id
    JOIN source_connections c ON c.account_id=r.account_id
    WHERE r.kind='${source}' AND m.timestamp>=@from AND m.timestamp<=@to
      AND ${groupEvidenceEligibleSql('r', 'c', db)}${sourceHeldWhere(source, 'm')}${draft}
      AND ${personPartySql(db)}`;
}

const SANITIZE_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g;

/** Held text as inert data: controls and direction overrides removed, blank runs collapsed. */
function sanitize(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(SANITIZE_CONTROLS, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** At most `max` Unicode code points, never splitting a surrogate pair. */
function boundCodePoints(text: string, max: number): { text: string; length: number; truncated: boolean } {
  const points = Array.from(text);
  return points.length <= max
    ? { text, length: points.length, truncated: false }
    : { text: points.slice(0, max).join(''), length: max, truncated: true };
}

export function contactGroupSuggestionInput(db: Db, opts: { now?: number | undefined } = {}): GroupSuggestionInput {
  const now = opts.now ?? Date.now();
  const from = groupSuggestionWindowStart(now);
  const params = { from, to: now };
  const accounts = db
    .prepare(
      `SELECT a.id,a.source,COALESCE(a.label,a.account_key) label FROM source_accounts a
      WHERE a.source IN (${GROUP_SUGGESTION_SOURCES.map(() => '?').join(',')})`,
    )
    .all(...GROUP_SUGGESTION_SOURCES) as Array<{ id: string; source: GroupSuggestionSource; label: string }>;
  const labels = new Map(accounts.map((a) => [a.id, a.label]));
  const sources = GROUP_SUGGESTION_SOURCES.filter((s) => accounts.some((a) => a.source === s));
  const drafts = sources.includes('apple-mail')
    ? appleMailRoleMailboxKeys(
        db,
        'drafts',
        accounts.filter((a) => a.source === 'apple-mail').map((a) => a.id),
      )
    : [];

  // 1. Every eligible conversation in the window, most recent first, stable ties.
  const all: Conversation[] = [];
  for (const source of sources)
    for (const row of db
      .prepare(
        `SELECT m.account_id account,${inboxIdentitySql(source)} identity,max(m.timestamp) last,count(*) n
        ${eligibleRows(db, source, drafts)} GROUP BY m.account_id,${inboxIdentitySql(source)}`,
      )
      .all(params) as Array<{ account: string; identity: string; last: number; n: number }>)
      all.push({ source, account: row.account, identity: row.identity, last: row.last, count: row.n });
  all.sort(
    (a, b) =>
      b.last - a.last ||
      (a.source < b.source ? -1 : a.source > b.source ? 1 : 0) ||
      (a.account < b.account ? -1 : a.account > b.account ? 1 : 0) ||
      (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0),
  );
  const conversations = all.slice(0, LIMITS.conversations);

  // 2. Newest records of each conversation, read 50 rows at a time, taken round-robin under the bounds.
  const queues = conversations.map((conversation) => ({ conversation, rows: [] as string[], offset: 0, done: false }));
  const nextRecord = (queue: (typeof queues)[number]): string | null => {
    if (!queue.rows.length && !queue.done) {
      const { source, account, identity } = queue.conversation;
      const native = INBOX_NATIVE_COLUMN[source];
      const page = db
        .prepare(
          `SELECT m.record_id id ${eligibleRows(db, source, drafts)}
          AND m.account_id=@account AND (m.${native}=@identity OR (coalesce(m.${native},'')='' AND m.record_id=@identity))
          ORDER BY m.timestamp DESC,m.record_id DESC LIMIT ${LIMITS.readPage} OFFSET @offset`,
        )
        .all({ ...params, account, identity, offset: queue.offset }) as Array<{ id: string }>;
      queue.offset += page.length;
      queue.done = page.length < LIMITS.readPage;
      queue.rows.push(...page.map((row) => row.id));
    }
    return queue.rows.shift() ?? null;
  };
  type Picked = Omit<GroupSuggestionRecord, 'ref' | 'conversation' | 'participants'> & { queue: number };
  const picked: Picked[] = [];
  let budget: number = LIMITS.totalCodePoints;
  let textLimited = false;
  let active = queues.map((_, index) => index);
  while (active.length && picked.length < LIMITS.records && !textLimited) {
    const still: number[] = [];
    for (const index of active) {
      if (picked.length >= LIMITS.records || textLimited) break;
      const queue = queues[index]!;
      let added = false;
      for (let id = nextRecord(queue); id !== null; id = nextRecord(queue)) {
        const record = getSourceRecord(db, id);
        const read = record ? readRetrievalSource(db, record) : undefined;
        const text = read && read.bodyStatus === 'ok' ? sanitize(read.body) : '';
        if (!record || !read || !text) continue;
        if (budget <= 0) {
          textLimited = true;
          break;
        }
        const bounded = boundCodePoints(text, Math.min(LIMITS.recordCodePoints, budget));
        budget -= bounded.length;
        if (budget <= 0) textLimited = true;
        picked.push({
          queue: index,
          recordId: record.id,
          revision: record.revision,
          source: queue.conversation.source,
          accountLabel: labels.get(record.account_id) ?? record.account_id,
          date: read.timestamp ?? queue.conversation.last,
          text: bounded.text,
          truncated: bounded.truncated,
        });
        added = true;
        break;
      }
      if (added || queue.rows.length || !queue.done) still.push(index);
    }
    active = still.filter((index) => queues[index]!.rows.length > 0 || !queues[index]!.done);
  }

  // 3. Each picked record's parties: one person Contact, an ambiguous shared identity, or neither.
  const parties = new Map<string, Array<{ contactId: string | null; ambiguous: boolean; value: string }>>();
  if (picked.length) {
    const rows = db
      .prepare(
        `SELECT p.record_id,p.ordinal,p.identity_value value,h.contact_id,h.shared,
          (SELECT count(*) FROM ${HOLDERS} hx WHERE hx.identity_kind=h.identity_kind AND hx.identity_value=h.identity_value) holders,
          ${contactKindSql('pc', db)} kind,${contactHiddenSql('pc')} hidden
        FROM source_participant_identifiers p
        JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
        JOIN ${HOLDERS} h ON ${partyOfContactSql('p', 'h', null)}
        JOIN contacts pc ON pc.id=h.contact_id
        WHERE p.record_id IN (SELECT value FROM json_each(?))
        ORDER BY p.record_id,p.ordinal,h.contact_id`,
      )
      .all(JSON.stringify(picked.map((p) => p.recordId))) as Array<{
      record_id: string;
      ordinal: number;
      value: string;
      contact_id: string;
      shared: number;
      holders: number;
      kind: string;
      hidden: number;
    }>;
    const seen = new Set<string>();
    for (const row of rows) {
      const key = `${row.record_id}\u0000${row.ordinal}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = parties.get(row.record_id) ?? [];
      if (row.shared === 1 || row.holders > 1) list.push({ contactId: null, ambiguous: true, value: row.value });
      else if (row.kind === 'person' && row.hidden === 0)
        list.push({ contactId: row.contact_id, ambiguous: false, value: row.value });
      parties.set(row.record_id, list);
    }
  }

  // 4. The 50 most frequent people, by record count, then the latest record, then ID.
  const stats = new Map<string, { records: number; last: number; identifier: string }>();
  for (const record of picked)
    for (const contactId of new Set(
      (parties.get(record.recordId) ?? []).flatMap((p) => (p.contactId ? [p.contactId] : [])),
    )) {
      const stat = stats.get(contactId);
      const identifier = (parties.get(record.recordId) ?? []).find((p) => p.contactId === contactId)!.value;
      if (stat) {
        stat.records++;
        stat.last = Math.max(stat.last, record.date);
      } else stats.set(contactId, { records: 1, last: record.date, identifier });
    }
  const ranked = [...stats.entries()].sort(
    ([a, x], [b, y]) => y.records - x.records || y.last - x.last || (a < b ? -1 : a > b ? 1 : 0),
  );
  const chosen = ranked.slice(0, LIMITS.candidates);
  const candidateRef = new Map(chosen.map(([id], index) => [id, `p${index + 1}`]));
  const recognition = contactRecognitionOf(
    db,
    chosen.map(([id]) => id),
  );
  const names = new Map(
    (
      db
        .prepare('SELECT id,display_name FROM contacts WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(chosen.map(([id]) => id))) as Array<{ id: string; display_name: string }>
    ).map((row) => [row.id, row.display_name]),
  );
  const candidates: GroupSuggestionCandidate[] = chosen.map(([id, stat]) => {
    const status = recognition.get(id)?.status === 'known' ? 'known' : 'unknown';
    return {
      ref: candidateRef.get(id)!,
      id,
      name: sanitize(names.get(id) ?? '').slice(0, 120) || stat.identifier,
      status,
      ...(status === 'unknown' ? { identifier: stat.identifier } : {}),
    };
  });

  // 5. Keep only records with a chosen candidate; order by conversation, then oldest first; assign references.
  const kept = picked.filter((record) =>
    (parties.get(record.recordId) ?? []).some((p) => p.contactId !== null && candidateRef.has(p.contactId)),
  );
  const usedQueues = [...new Set(kept.map((r) => r.queue))].sort((a, b) => a - b);
  const conversationRef = new Map(usedQueues.map((queue, index) => [queue, `c${index + 1}`]));
  kept.sort((a, b) => a.queue - b.queue || a.date - b.date || (a.recordId < b.recordId ? -1 : 1));
  const records: GroupSuggestionRecord[] = kept.map((record, index) => ({
    ref: `r${index + 1}`,
    recordId: record.recordId,
    revision: record.revision,
    source: record.source,
    accountLabel: record.accountLabel,
    conversation: conversationRef.get(record.queue)!,
    date: record.date,
    text: record.text,
    truncated: record.truncated,
    participants: (parties.get(record.recordId) ?? []).map((p) => ({
      candidate: p.contactId !== null ? (candidateRef.get(p.contactId) ?? null) : null,
      ambiguous: p.ambiguous,
    })),
  }));
  const selectedConversations = usedQueues.map((queue) => {
    const c = queues[queue]!.conversation;
    return {
      ref: conversationRef.get(queue)!,
      source: c.source,
      accountLabel: labels.get(c.account) ?? c.account,
      recordCount: records.filter((r) => r.conversation === conversationRef.get(queue)).length,
    };
  });

  const eligibleInSelected = conversations.reduce((n, c) => n + c.count, 0);
  const importingAccounts = db
    .prepare(
      `SELECT count(*) FROM source_connections c JOIN source_accounts a ON a.id=c.account_id
      WHERE c.enabled=1 AND c.ingestion_status='active' AND a.source IN (${GROUP_SUGGESTION_SOURCES.map(() => '?').join(',')})`,
    )
    .pluck()
    .get(...GROUP_SUGGESTION_SOURCES) as number;
  const truncated = records.filter((r) => r.truncated).length;
  const textCodePoints = records.reduce((n, r) => n + Array.from(r.text).length, 0);
  const omittedRecords = Math.max(0, eligibleInSelected - records.length);
  const coverage = {
    windowDays: LIMITS.windowDays,
    windowFrom: from,
    windowTo: now,
    eligibleConversations: all.length,
    selectedConversations: selectedConversations.length,
    selectedRecords: records.length,
    omittedRecords,
    truncatedRecords: truncated,
    textCodePoints,
    textLimited,
    candidateContacts: candidates.length,
    omittedCandidates: Math.max(0, ranked.length - candidates.length),
    importingAccounts,
    partial:
      all.length > conversations.length ||
      omittedRecords > 0 ||
      truncated > 0 ||
      textLimited ||
      ranked.length > candidates.length ||
      importingAccounts > 0,
  };
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        records.map((r) => [r.recordId, r.revision, r.conversation]),
        candidates.map((c) => [c.ref, c.id, c.status]),
      ]),
    )
    .digest('hex')
    .slice(0, 32);
  return {
    window: { from, to: now, days: LIMITS.windowDays },
    candidates,
    conversations: selectedConversations,
    records,
    coverage,
    fingerprint,
  };
}
