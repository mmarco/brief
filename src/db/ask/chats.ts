/**
 * Chats — the storage behind Ask (docs/designs/search-ask-chats.md §2.2, §4.4).
 *
 * Pure functions over a `Db`, like every other module in `src/db/`. Nothing
 * here talks to a model, a window or the filesystem; main drives the stream
 * and calls `flushAssistantContent` / `finishAssistantMessage` as it goes
 * (D49), and boot calls `sweepInterruptedChats`.
 *
 * THE MESSAGE TREE. Every turn is a row with a `parent_id`. An edit or a
 * regeneration inserts a SIBLING under the same parent and moves
 * `chats.head_message_id`; the abandoned branch is never deleted and stays
 * readable through `setChatHead`.
 *
 *            u1 "when did Anna send the Q3 deck?"      depth 0
 *             ├── a1  (regenerated: a1 and a1' are siblings)
 *             │    └── u2 ─── a2                       depth 2, 3
 *             └── a1' ◀── head_message_id              depth 1
 *                  └── u2' ── a2' ◀── head after Send   depth 2, 3
 *
 *   head branch = head_message_id walked up through parent_id, reversed:
 *       u1 ─▶ a1' ─▶ u2' ─▶ a2'      (getChat returns exactly these, oldest first)
 *   messageCount = head.depth + 1     (why `depth` is a stored column)
 *   siblingIndex / siblingCount = position among rows sharing (chat_id, parent_id)
 *
 * Context items are the saved copies of what an answer's tools sent the model
 * (D45; tool-driven Ask): the snippet or whole text as sent, never re-read.
 * Since retain-deleted-source-records the text, metadata and attachment facts
 * of a copy, and every source-bearing part of a tool result, are exact
 * representations OWNED BY THE RECORD'S RETAINED SOURCE VERSION
 * (src/db/ask/sourceEvidence.ts); an item and a call hold identity, coverage and
 * the association only. Keep and Disconnect keep them; Delete from Brief and
 * account Delete purge them in every branch (citations keep their identity and
 * read Deleted from Brief); generated questions and answers are never touched.
 * Copies written before that change are read through under the same purge
 * boundary until the bounded upgrade converts them.
 */

import { isContactMention, type ContactMention } from '../../shared/web/contactMention.js';
import { CITE_RX } from '../../shared/web/citations';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index.js';
import type {
  ChatMessage,
  ChatMessageStatus,
  ChatPage,
  ChatSummary,
  ChatView,
  ContentBodyStatus,
  ChatToolCall,
  ContextItem,
  LlmDowngradeReason,
  LlmProviderId,
  ContentSource,
  SourceEntry,
} from '../../shared/web/types.js';
import type { ContentContext } from '../../shared/web/context.js';
import type { BodyFormat } from '../../shared/web/sourceBody/bodyDialect.js';
import { sourceEligibleSql } from '../source/sourceRetrieval.js';
import { attachPlaces, parsePlace } from '../searchPlace.js';
import type { SearchHitPlace } from '../../shared/web/types.js';
import {
  MEDIA_KINDS,
  type SavedSourceReference,
  type AttachmentFacts,
  type AttachmentSummary,
  type AttachmentCoverage,
  type AttachmentAvailability,
  type MediaKind,
} from '../../shared/web/sourceRetrieval.js';
import { MAX_LIMIT, MalformedCursorError, decodeCursor, encodeCursor } from '../_cursor.js';
import { stmt } from '../statements.js';
import { resolveContactId } from '../contacts/contactClustering.js';
import {
  SOURCE_VERSION_PROVENANCES,
  type SourceLifecycleState,
  type SourceVersionProvenance,
} from '../../shared/web/sourceLifecycle.js';
import {
  evidenceDeniedSql,
  hasSourceEvidenceStore,
  linkContextItemEvidence,
  materializeToolCall,
  recordToolEvidence,
  type SegmentOwners,
  type SentEvidence,
} from './sourceEvidence.js';
import { redactFileEvidence, saveToolFiles, listAskFileCitations } from './fileEvidence.js';
import type { SentFile } from '../../mcp/tools/files.js';

export { MAX_LIMIT, MalformedCursorError };

/** Characters of the first question kept as the title (§1.4). */
export const TITLE_MAX_CHARS = 60;

/** One record a tool sent, to freeze on the answer that received it. */
export interface AttachSourceInput {
  entry: SourceEntry;
  origin: ContextItem['origin'];
  /** A tool-produced copy (mcp-tool-ask): the call, and what the model received. */
  toolCallId?: string | null;
  sentAs?: ContextItem['sentAs'];
}

/** Everything `finishAssistantMessage` records when a stream ends. */
export interface FinishAssistantArgs {
  messageId: string;
  /** The final text; the last flush, applied inside the same UPDATE. */
  content: string;
  status: Exclude<ChatMessageStatus, 'streaming'>;
  finish?: 'stop' | 'length' | null;
  error?: string | null;
  provider?: LlmProviderId | null;
  modelId?: string | null;
  tier?: 0 | 1 | 2 | null;
  downgradeReason?: LlmDowngradeReason | null;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    /** D62: Anthropic prompt caching. */
    cacheReadTokens?: number | null;
    cacheWriteTokens?: number | null;
  };
  /** An id the model cited that was never sent became plain text. */
  citationsRemoved?: boolean;
  /** The answer reached the tool-call limit. */
  notice?: 'tool-limit' | null;
}

// ─── Row shapes ───────────────────────────────────────────────────────────

interface ChatDbRow {
  id: string;
  title: string;
  title_is_custom: number;
  created_at: number;
  last_active_at: number;
  head_message_id: string | null;
  draft: string;
  view_anchor_message_id: string | null;
}

export interface ChatSummaryDbRow {
  id: string;
  title: string;
  title_is_custom: number;
  last_active_at: number;
  message_count: number;
  has_removed_sources: number;
  streaming: number;
  /** The raw Contact id the chat was asked from, before redirects (chat_contact_links). */
  link_contact_id: string | null;
}

interface MessageDbRow {
  id: string;
  chat_id: string;
  parent_id: string | null;
  role: string;
  content: string;
  contact_mention?: string | null;
  status: string;
  finish: string | null;
  error: string | null;
  provider: string | null;
  model_id: string | null;
  tier: number | null;
  downgrade_reason: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  citations_removed: number;
  notice: string | null;
  created_at: number;
  updated_at: number;
  sibling_index: number;
  sibling_count: number;
}

interface ContextItemDbRow {
  id: string;
  chat_id: string;
  message_id: string;
  content_id: string;
  source: string;
  context: string;
  title: string | null;
  content_timestamp: number;
  entry_json: string;
  body_snapshot: string;
  origin: string;
  attached_at: number;
  source_removed: number;
  source_account_id: string | null;
  source_record_id: string | null;
  source_revision: number | null;
  tool_call_id: string | null;
  sent_as: string;
  /** Profiles with source-owned evidence (migration 079) only: see ITEM_EVIDENCE. */
  has_evidence?: number;
  rep_text?: string | null;
  rep_meta?: string | null;
  rep_attachments?: string | null;
  rep_provenance?: string | null;
  lifecycle_state?: string | null;
  denied?: number;
}

interface ToolCallDbRow {
  id: string;
  message_id: string;
  seq: number;
  name: string;
  arguments_json: string;
  status: string;
  error: string | null;
  result_text: string | null;
  record_ids_json: string;
  started_at: number;
  finished_at: number | null;
}

/** The half of a SourceEntry that has no column of its own. */
interface EntryJson {
  timestampMissing?: boolean;
  allDay?: true;
  threadId: string | null;
  bodyStatus: ContentBodyStatus;
  deepLink: string | null;
  participants: { name: string; identifiers: string[] }[];
  metadataLines: string[];
  attachmentSummary?: AttachmentSummary;
  attachmentFacts?: AttachmentFacts;
  topics: string[];
  place?: SearchHitPlace;
  bodyFormat?: BodyFormat;
}

// ─── Coercions ────────────────────────────────────────────────────────────
//
// The CHECK constraints in migration 011 make the message columns safe to
// cast. The ones without a CHECK (`provider`, and everything inside
// `entry_json`) are coerced the way `content.ts` coerces `body_status`: an
// unrecognized value becomes the honest fallback rather than leaking a
// string the renderer's union does not contain.

const MESSAGE_STATUSES: readonly string[] = ['complete', 'streaming', 'cancelled', 'error', 'interrupted'];
const PROVIDERS: readonly string[] = ['anthropic', 'llmapi', 'openrouter', 'openai', 'local'];
const BODY_STATUSES: readonly string[] = ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'];

function coerceStatus(raw: string): ChatMessageStatus {
  return MESSAGE_STATUSES.includes(raw) ? (raw as ChatMessageStatus) : 'error';
}

function coerceProvider(raw: string | null): LlmProviderId | null {
  return raw !== null && PROVIDERS.includes(raw) ? (raw as LlmProviderId) : null;
}

function coerceBodyStatus(raw: unknown): ContentBodyStatus {
  return typeof raw === 'string' && BODY_STATUSES.includes(raw) ? (raw as ContentBodyStatus) : 'failed';
}

/** A copy saved before preserve-source-formatting has no format. An unknown value is dropped, not guessed. */
function coerceBodyFormat(raw: unknown): BodyFormat | undefined {
  return raw === 'html' || raw === 'text' || raw === 'markdown' ? raw : undefined;
}

function asStringArray(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

function attachmentCoverage(raw: unknown): AttachmentCoverage | null {
  return raw === 'complete' || raw === 'unknown' || raw === 'unsupported' ? raw : null;
}
function parseAttachmentSummary(raw: unknown): AttachmentSummary | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as Record<string, unknown>;
  const coverage = attachmentCoverage(value['coverage']);
  if (!coverage || !Array.isArray(value['kinds'])) return;
  const kinds = value['kinds'].filter((kind): kind is MediaKind => MEDIA_KINDS.includes(kind));
  return { coverage, kinds };
}
function parseAttachmentFacts(raw: unknown): AttachmentFacts | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as Record<string, unknown>;
  const coverage = attachmentCoverage(value['coverage']);
  if (!coverage || !Array.isArray(value['attachments'])) return;
  const attachments: AttachmentFacts['attachments'] = [];
  for (const item of value['attachments']) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    if (!MEDIA_KINDS.includes(a['kind'] as MediaKind)) continue;
    const state = a['availability'];
    const availability: AttachmentAvailability =
      state === 'available' || state === 'not-downloaded' || state === 'unavailable' ? state : 'unknown';
    attachments.push({
      kind: a['kind'] as MediaKind,
      filename: typeof a['filename'] === 'string' ? a['filename'] : null,
      mimeType: typeof a['mimeType'] === 'string' ? a['mimeType'] : null,
      declaredSize:
        typeof a['declaredSize'] === 'number' && Number.isSafeInteger(a['declaredSize']) && a['declaredSize'] >= 0
          ? a['declaredSize']
          : null,
      availability,
    });
  }
  return { coverage, attachments };
}

function parseEntryJson(raw: string): EntryJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const obj: Record<string, unknown> =
    parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const participants = Array.isArray(obj['participants'])
    ? obj['participants'].flatMap((p): { name: string; identifiers: string[] }[] => {
        if (p === null || typeof p !== 'object') return [];
        const rec = p as Record<string, unknown>;
        const name = rec['name'];
        if (typeof name !== 'string') return [];
        return [{ name, identifiers: asStringArray(rec['identifiers']) }];
      })
    : [];
  const attachmentSummary = parseAttachmentSummary(obj['attachmentSummary']);
  const attachmentFacts = parseAttachmentFacts(obj['attachmentFacts']);
  const place = parsePlace(obj['place']);
  const bodyFormat = coerceBodyFormat(obj['bodyFormat']);
  return {
    ...(obj['timestampMissing'] === true ? { timestampMissing: true } : {}),
    ...(obj['allDay'] === true ? { allDay: true as const } : {}),
    threadId: typeof obj['threadId'] === 'string' ? obj['threadId'] : null,
    bodyStatus: coerceBodyStatus(obj['bodyStatus']),
    deepLink: typeof obj['deepLink'] === 'string' ? obj['deepLink'] : null,
    participants,
    metadataLines: asStringArray(obj['metadataLines']),
    ...(attachmentSummary ? { attachmentSummary } : {}),
    ...(attachmentFacts ? { attachmentFacts } : {}),
    topics: asStringArray(obj['topics']),
    ...(place ? { place } : {}),
    ...(bodyFormat ? { bodyFormat } : {}),
  };
}

function mapMessage(r: MessageDbRow): ChatMessage {
  const mention = jsonObject(r.contact_mention);
  return {
    id: r.id,
    chatId: r.chat_id,
    parentId: r.parent_id,
    siblingIndex: r.sibling_index,
    siblingCount: r.sibling_count,
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: r.content,
    ...(isContactMention(mention, r.content) ? { contactMention: mention } : {}),
    status: coerceStatus(r.status),
    finish: r.finish === 'stop' || r.finish === 'length' ? r.finish : null,
    error: r.error,
    provider: coerceProvider(r.provider),
    modelId: r.model_id,
    tier: r.tier === 0 || r.tier === 1 || r.tier === 2 ? r.tier : null,
    downgradeReason:
      r.downgrade_reason === 'no-key' || r.downgrade_reason === 'personal-local' ? r.downgrade_reason : null,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    citationsRemoved: r.citations_removed !== 0,
    notice: r.notice === 'tool-limit' ? 'tool-limit' : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** A JSON object column, or {} when it is not one. */
function jsonObject(raw: string | null | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Where a saved copy's text and metadata come from (retain-deleted-source-records): its source-owned representation
 * (`rep`), nothing at all once the evidence is denied (Deleted from Brief: identity only), or the row's own columns
 * for a copy written before source-owned evidence existed (read through until the upgrade converts it).
 */
function savedCopyFields(r: ContextItemDbRow): {
  lifecycle?: SourceLifecycleState;
  provenance?: SourceVersionProvenance;
  title: string | null;
  timestamp: number | null;
  bodyMd: string;
  rest: EntryJson;
} {
  const evidenceStore = r.has_evidence !== undefined;
  const state: SourceLifecycleState =
    r.lifecycle_state === 'deleted-at-source' ||
    r.lifecycle_state === 'access-lost' ||
    r.lifecycle_state === 'deleted-from-brief'
      ? r.lifecycle_state
      : 'current';
  if (evidenceStore && (r.denied || (r.has_evidence && (r.rep_text ?? null) === null)))
    return {
      lifecycle: 'deleted-from-brief',
      title: null,
      timestamp: null,
      bodyMd: '',
      rest: { ...parseEntryJson('{}'), participants: [], metadataLines: [], topics: [] },
    };
  if (evidenceStore && r.has_evidence) {
    const meta = jsonObject(r.rep_meta);
    const rest = parseEntryJson(JSON.stringify({ ...meta, ...jsonObject(r.rep_attachments) }));
    const timestamp = meta['timestamp'];
    const provenance = SOURCE_VERSION_PROVENANCES.find((p) => p === r.rep_provenance);
    return {
      lifecycle: state,
      ...(provenance ? { provenance } : {}),
      title: typeof meta['title'] === 'string' ? meta['title'] : null,
      timestamp: typeof timestamp === 'number' ? timestamp : null,
      bodyMd: r.rep_text ?? '',
      rest,
    };
  }
  const rest = parseEntryJson(r.entry_json);
  return {
    ...(evidenceStore ? { lifecycle: state } : {}),
    title: r.title,
    timestamp: rest.timestampMissing ? null : r.content_timestamp,
    bodyMd: r.body_snapshot,
    rest,
  };
}

function mapContextItem(r: ContextItemDbRow): ContextItem {
  const { lifecycle, provenance, title, timestamp, bodyMd, rest } = savedCopyFields(r);
  const reference: SavedSourceReference = {
    kind: 'source',
    source: r.source as import('../../source/contract.js').SourceKind,
    accountId: r.source_account_id ?? '',
    recordId: r.source_record_id ?? r.content_id,
  };
  const entry: SourceEntry = {
    contentId: r.content_id,
    source: r.source as ContentSource,
    reference,
    ...(r.source_revision === null ? {} : { sentRevision: r.source_revision }),
    context: r.context as ContentContext,
    timestamp,
    ...(rest.allDay ? { allDay: true as const } : {}),
    title,
    threadId: rest.threadId,
    bodyStatus: rest.bodyStatus,
    deepLink: rest.deepLink,
    participants: rest.participants,
    metadataLines: rest.metadataLines,
    ...(rest.attachmentSummary ? { attachmentSummary: rest.attachmentSummary } : {}),
    ...(rest.attachmentFacts ? { attachmentFacts: rest.attachmentFacts } : {}),
    topics: rest.topics,
    bodyMd,
    ...(rest.bodyFormat ? { bodyFormat: rest.bodyFormat } : {}),
    ...(rest.place ? { place: rest.place } : {}),
  };
  return {
    ...(lifecycle ? { lifecycle } : {}),
    ...(provenance ? { provenance } : {}),
    id: r.id,
    chatId: r.chat_id,
    messageId: r.message_id,
    contentId: r.content_id,
    reference,
    entry,
    origin: r.origin === 'manual' ? 'manual' : 'retrieval',
    attachedAt: r.attached_at,
    sourceRemoved: r.source_removed !== 0,
    toolCallId: r.tool_call_id,
    sentAs: r.sent_as === 'snippet' ? 'snippet' : 'whole',
  };
}

const TOOL_CALL_STATUSES: readonly string[] = ['running', 'ok', 'error', 'cancelled'];
function mapToolCall(db: Db, r: ToolCallDbRow): ChatToolCall {
  let args: unknown;
  try {
    args = JSON.parse(r.arguments_json);
  } catch {
    args = {};
  }
  // What the model received, materialized from source-owned evidence behind the purge boundary.
  const result = materializeToolCall(db, r);
  return {
    id: r.id,
    messageId: r.message_id,
    seq: r.seq,
    name: r.name,
    arguments:
      typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {},
    status: TOOL_CALL_STATUSES.includes(r.status) ? (r.status as ChatToolCall['status']) : 'error',
    error: r.error,
    resultText: result.text,
    recordIds: result.recordIds,
    ...(hasSourceEvidenceStore(db) ? { purgedRecordIds: result.purgedRecordIds } : {}),
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

// ─── SQL fragments shared by getChat and the message reads ────────────────

/**
 * Siblings are counted by insertion order, `(created_at, rowid)`. rowid, not
 * id: two branches created inside the same millisecond would otherwise be
 * ordered by a random UUID, and the "‹ 2/3 ›" switcher would renumber itself
 * between reads. `IS` compares parent_id NULL-safely, so root turns are one
 * sibling group.
 */
const SIBLING_COLUMNS = `
  (SELECT COUNT(*) FROM chat_messages s
     WHERE s.chat_id = m.chat_id AND s.parent_id IS m.parent_id) AS sibling_count,
  (SELECT COUNT(*) FROM chat_messages s
     WHERE s.chat_id = m.chat_id AND s.parent_id IS m.parent_id
       AND (s.created_at < m.created_at
            OR (s.created_at = m.created_at AND s.rowid < m.rowid))) AS sibling_index`;

const MESSAGE_COLUMNS = `m.id, m.chat_id, m.parent_id, m.role, m.content, m.contact_mention, m.status,
  m.finish, m.error, m.provider, m.model_id, m.tier, m.downgrade_reason,
  m.input_tokens, m.output_tokens, m.cache_read_tokens, m.cache_write_tokens,
  m.citations_removed, m.notice, m.created_at, m.updated_at,${SIBLING_COLUMNS}`;

/** The head branch as ids: the head walked up through parent_id. */
const HEAD_BRANCH_CTE = `
  WITH RECURSIVE branch(id, parent_id) AS (
    SELECT id, parent_id FROM chat_messages
      WHERE id = (SELECT head_message_id FROM chats WHERE id = @chatId)
    UNION ALL
    SELECT p.id, p.parent_id FROM chat_messages p JOIN branch b ON p.id = b.parent_id
  )`;

/** Saved copies stay; this predicate only decides whether their live source remains (active: a source deletion removes it). */
const REMOVED_SOURCE = `NOT EXISTS(SELECT 1 FROM teams_visible_citations tc WHERE tc.record_id=i.content_id) AND NOT EXISTS(
  SELECT 1 FROM source_records r JOIN source_connections c ON c.account_id=r.account_id
  WHERE r.id=i.source_record_id AND r.account_id=i.source_account_id AND r.kind=i.source
  AND ${sourceEligibleSql('r', 'c', 'active')})`;

/**
 * A saved copy's source-owned evidence (retain-deleted-source-records): the representation its association names,
 * the record's lifecycle state and whether its evidence is denied (Delete from Brief accepted, or its account being
 * deleted). Empty on a profile older than migration 079, which holds only Ask's own copies.
 */
function itemEvidence(db: Db): { columns: string; joins: string } {
  if (!hasSourceEvidenceStore(db)) return { columns: '', joins: '' };
  const record = 'COALESCE(i.source_record_id,i.content_id)';
  return {
    columns: `,
      EXISTS(SELECT 1 FROM ask_source_version_refs er WHERE er.context_item_id=i.id) AS has_evidence,
      rep.text AS rep_text, rep.metadata_json AS rep_meta, rep.attachments_json AS rep_attachments,
      rv.provenance AS rep_provenance,
      (SELECT state FROM source_record_lifecycle WHERE record_id=${record}) AS lifecycle_state,
      ${evidenceDeniedSql(record, `COALESCE(rv.account_id,i.source_account_id,(SELECT account_id FROM source_records WHERE id=${record}))`)} AS denied`,
    joins: `
      LEFT JOIN source_evidence_representations rep ON rep.id=(
        SELECT er.representation_id FROM ask_source_version_refs er WHERE er.context_item_id=i.id
        ORDER BY er.created_at DESC, er.rowid DESC LIMIT 1)
      LEFT JOIN source_record_versions rv ON rv.id=rep.version_id`,
  };
}

// ─── Writes ───────────────────────────────────────────────────────────────

/**
 * The first 60 characters of the question, whitespace collapsed.
 *
 * Collapsed because a pasted question arrives with newlines and the sidebar
 * row is one line; sliced by code point, so an emoji or a CJK pair is never
 * cut in half into a lone surrogate.
 */
export function chatTitleFromQuestion(question: string): string {
  const oneLine = question.replace(/\s+/g, ' ').trim();
  return [...oneLine].slice(0, TITLE_MAX_CHARS).join('');
}

/**
 * Insert saved copies; returns their IDs in order. With source-owned evidence (`evidence`), a copy holds identity,
 * coverage and context only: its title, date, metadata and text belong to the representation its evidence
 * association names (src/db/ask/sourceEvidence.ts), never to Ask.
 */
function insertContextItems(
  db: Db,
  args: {
    chatId: string;
    messageId: string;
    sources: readonly AttachSourceInput[];
    nowMs: number;
    evidence?: boolean;
  },
): string[] {
  const stmt = db.prepare(
    `INSERT INTO chat_context_items
       (id, chat_id, message_id, content_id, source, context, title,
        content_timestamp, entry_json, body_snapshot, origin, attached_at,
        reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
     VALUES (@id, @chatId, @messageId, @contentId, @source, @context, @title,
        @contentTimestamp, @entryJson, @bodySnapshot, @origin, @attachedAt,
        @referenceKind,@sourceAccountId,@sourceRecordId,@sourceRevision,@toolCallId,@sentAs)`,
  );
  const ids: string[] = [];
  for (const src of args.sources) {
    const e = src.entry;
    const ref = e.reference;
    if (
      !ref ||
      ref.kind !== 'source' ||
      !Number.isSafeInteger(e.sentRevision) ||
      e.sentRevision! < 1 ||
      ref.recordId !== e.contentId ||
      ref.source !== e.source
    )
      throw new Error('invalid-reviewed-source');
    const owned = args.evidence === true;
    const id = randomUUID();
    ids.push(id);
    stmt.run({
      id,
      chatId: args.chatId,
      messageId: args.messageId,
      contentId: e.contentId,
      source: e.source,
      context: e.context,
      title: owned ? null : e.title,
      contentTimestamp: owned ? 0 : (e.timestamp ?? 0),
      entryJson: owned ? '{}' : JSON.stringify(entryJson(e)),
      bodySnapshot: owned ? '' : e.bodyMd,
      origin: src.origin,
      attachedAt: args.nowMs,
      referenceKind: ref.kind,
      sourceAccountId: ref.kind === 'source' ? ref.accountId : null,
      sourceRecordId: ref.kind === 'source' ? ref.recordId : null,
      sourceRevision: ref.kind === 'source' ? e.sentRevision : null,
      toolCallId: src.toolCallId ?? null,
      sentAs: src.sentAs ?? 'whole',
    });
  }
  return ids;
}

function entryJson(e: SourceEntry): EntryJson {
  return {
    ...(e.timestamp === null ? { timestampMissing: true } : {}),
    ...(e.allDay ? { allDay: true as const } : {}),
    threadId: e.threadId,
    bodyStatus: e.bodyStatus,
    deepLink: e.deepLink,
    participants: e.participants,
    metadataLines: e.metadataLines,
    ...(e.attachmentSummary ? { attachmentSummary: e.attachmentSummary } : {}),
    ...(e.attachmentFacts ? { attachmentFacts: e.attachmentFacts } : {}),
    topics: e.topics,
    ...(e.place ? { place: e.place } : {}),
    ...(e.bodyFormat ? { bodyFormat: e.bodyFormat } : {}),
  };
}

// ─── Tool calls (mcp-tool-ask) ────────────────────────────────────────────

/** A tool call an answer is starting: status `running`, seq in call order. */
export function insertToolCall(
  db: Db,
  args: { messageId: string; seq: number; name: string; arguments: Record<string, unknown> },
  nowMs: number = Date.now(),
): string {
  const parent = requireMessage(db, args.messageId);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,started_at)
    VALUES(?,?,?,?,?,?,'running',?)`,
  ).run(id, parent.chatId, args.messageId, args.seq, args.name, JSON.stringify(args.arguments), nowMs);
  return id;
}

/**
 * A finished call: what the model received, and a saved copy of every record
 * whose text that was, on the answer (one transaction). A record already
 * copied on this answer keeps one row: a snippet is upgraded to the whole
 * text when a later call sent it whole, never the reverse.
 *
 * With source-owned evidence (migration 079; retain-deleted-source-records) this is the ONE completion owner of
 * Ask evidence: inside the same immediate transaction it consults the purge boundary, binds each sent record to its
 * source version (`recordToolEvidence`), stores the result as a manifest and writes no source text into
 * `result_text` or the saved copies. A record whose Delete from Brief was accepted while the call ran is associated
 * content-free and never reattached.
 */
export function finishToolCall(
  db: Db,
  args: {
    toolCallId: string;
    ok: boolean;
    resultText: string;
    sent: readonly SentEvidence[];
    files?: readonly SentFile[];
    /** Record-derived values in the result and the records each came from (the tools' side channel). */
    owners?: readonly SegmentOwners[];
  },
  nowMs: number = Date.now(),
): void {
  const call = db
    .prepare<[string], { chat_id: string; message_id: string }>(
      'SELECT chat_id,message_id FROM chat_tool_calls WHERE id=?',
    )
    .get(args.toolCallId);
  if (!call) throw new Error(`No tool call with id ${JSON.stringify(args.toolCallId)}`);
  // Each copy freezes where its record lives (search-ask-together), for the
  // Sources rail, only while the record is still at the revision the model
  // received; the model's result text is untouched. Read before the write
  // transaction (broaden-ask-tools): reads inside a deferred transaction made
  // its first write fail at once with "database is locked" whenever a worker
  // committed meanwhile, as the index replay after migration 054 does.
  const places = new Map(
    attachPlaces(
      db,
      args.sent.map((s) => ({
        recordId: s.entry.reference?.recordId ?? s.entry.contentId,
        accountId: s.entry.reference?.accountId ?? '',
        ...(s.entry.sentRevision === undefined ? {} : { revision: s.entry.sentRevision }),
      })),
    ).map((p) => [p.recordId, p.place]),
  );
  const evidence = hasSourceEvidenceStore(db);
  // Immediate: the write lock is taken first, so busy_timeout waits for other writers.
  db.transaction(() => {
    // Under the lock, recheck each place's record is still at the revision the model received:
    // a worker may have revised or removed it since the places were read.
    const current = db.prepare<[string], { revision: number }>(
      "SELECT revision FROM source_records WHERE id=? AND state='live'",
    );
    const withPlace = (entry: SourceEntry): SourceEntry => {
      const recordId = entry.reference?.recordId ?? entry.contentId;
      const place = places.get(recordId);
      if (!place) return entry;
      if (entry.sentRevision !== undefined && current.get(recordId)?.revision !== entry.sentRevision) return entry;
      return { ...entry, place };
    };
    const sent = args.sent.map((s) => ({ ...s, entry: withPlace(s.entry) }));
    // Source-owned evidence: the purge boundary is consulted here, under the write lock, before anything is added.
    const owned = evidence && (args.ok || sent.length > 0);
    const resultText = redactFileEvidence(args.resultText, args.files ?? []);
    if (owned)
      recordToolEvidence(db, { toolCallId: args.toolCallId, resultText, sent, owners: args.owners ?? [] }, nowMs);
    saveToolFiles(db, args.toolCallId, args.files ?? [], nowMs);
    db.prepare(
      `UPDATE chat_tool_calls SET status=?,error=?,result_text=?,record_ids_json=?,finished_at=? WHERE id=?`,
    ).run(
      args.ok ? 'ok' : 'error',
      args.ok ? null : owned ? 'The tool call failed.' : args.resultText,
      owned ? null : resultText,
      JSON.stringify(sent.map((s) => s.entry.contentId)),
      nowMs,
      args.toolCallId,
    );
    const existing = db.prepare<[string, string], { id: string; sent_as: string }>(
      'SELECT id,sent_as FROM chat_context_items WHERE message_id=? AND content_id=?',
    );
    const fresh: AttachSourceInput[] = [];
    for (const s of sent) {
      const row = existing.get(call.message_id, s.entry.contentId);
      if (!row) {
        if (!fresh.some((f) => f.entry.contentId === s.entry.contentId))
          fresh.push({ entry: s.entry, origin: 'retrieval', toolCallId: args.toolCallId, sentAs: s.sentAs });
        else if (s.sentAs === 'whole')
          fresh.splice(
            fresh.findIndex((f) => f.entry.contentId === s.entry.contentId),
            1,
            { entry: s.entry, origin: 'retrieval', toolCallId: args.toolCallId, sentAs: 'whole' },
          );
        continue;
      }
      if (row.sent_as === 'snippet' && s.sentAs === 'whole') {
        if (evidence) {
          db.prepare(
            `UPDATE chat_context_items SET body_snapshot='',entry_json='{}',title=NULL,content_timestamp=0,sent_as='whole',tool_call_id=?,source_revision=COALESCE(?,source_revision) WHERE id=?`,
          ).run(args.toolCallId, s.entry.sentRevision ?? null, row.id);
          linkContextItemEvidence(db, row.id, args.toolCallId, s.entry.reference?.recordId ?? s.entry.contentId);
        } else
          db.prepare(
            `UPDATE chat_context_items SET body_snapshot=?,entry_json=?,title=?,sent_as='whole',tool_call_id=?,source_revision=COALESCE(?,source_revision) WHERE id=?`,
          ).run(
            s.entry.bodyMd,
            JSON.stringify(entryJson(s.entry)),
            s.entry.title,
            args.toolCallId,
            s.entry.sentRevision ?? null,
            row.id,
          );
      }
    }
    const ids = insertContextItems(db, {
      chatId: call.chat_id,
      messageId: call.message_id,
      sources: fresh,
      nowMs,
      evidence,
    });
    if (evidence)
      fresh.forEach((f, i) =>
        linkContextItemEvidence(db, ids[i]!, args.toolCallId, f.entry.reference?.recordId ?? f.entry.contentId),
      );
  }).immediate();
}

/** One tool call as the Ask page shows it. */
export function getToolCall(db: Db, toolCallId: string): ChatToolCall | null {
  const row = db
    .prepare<[string], ToolCallDbRow>(
      `SELECT id,message_id,seq,name,arguments_json,status,error,result_text,record_ids_json,started_at,finished_at
    FROM chat_tool_calls WHERE id=?`,
    )
    .get(toolCallId);
  return row ? mapToolCall(db, row) : null;
}

/** Calls still running when an answer ends (Stop, an error, Ask off, a crash) are cancelled. */
function cancelRunningToolCalls(db: Db, where: string, param: string | null, nowMs: number): void {
  db.prepare(`UPDATE chat_tool_calls SET status='cancelled',finished_at=? WHERE status='running'${where}`).run(
    nowMs,
    ...(param === null ? [] : [param]),
  );
}

function insertMessageRow(
  db: Db,
  row: {
    id: string;
    chatId: string;
    parentId: string | null;
    depth: number;
    role: 'user' | 'assistant';
    content: string;
    status: ChatMessageStatus;
    nowMs: number;
    /** A question's Brief context at Send (benchmark-fast-ask-models); null for answers. */
    contextSnapshot?: string | null | undefined;
  },
): void {
  const { contextSnapshot, ...fields } = row;
  // Name the snapshot column only when there is one, so a row without it is the
  // same insert as before migration 048 (historical migration tests write chats
  // on older profiles through these functions).
  if (contextSnapshot === null || contextSnapshot === undefined) {
    db.prepare(
      `INSERT INTO chat_messages
         (id, chat_id, parent_id, depth, role, content, status, citations_removed,
          created_at, updated_at)
       VALUES (@id, @chatId, @parentId, @depth, @role, @content, @status, 0, @nowMs, @nowMs)`,
    ).run(fields);
    return;
  }
  db.prepare(
    `INSERT INTO chat_messages
       (id, chat_id, parent_id, depth, role, content, status, citations_removed,
        created_at, updated_at, context_snapshot)
     VALUES (@id, @chatId, @parentId, @depth, @role, @content, @status, 0, @nowMs, @nowMs, @contextSnapshot)`,
  ).run({ ...fields, contextSnapshot });
}

/**
 * The Brief context each question was sent with, by message id. Main only: the
 * snapshot is replayed to the model and never crosses IPC. A question saved
 * before migration 048, or an answer, has none and is absent from the map.
 */
export function contextSnapshots(db: Db, messageIds: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (messageIds.length === 0) return out;
  const rows = db
    .prepare(
      `SELECT id, context_snapshot FROM chat_messages WHERE context_snapshot IS NOT NULL AND id IN (${messageIds.map(() => '?').join(',')})`,
    )
    .all(...messageIds) as { id: string; context_snapshot: string }[];
  for (const row of rows) out.set(row.id, row.context_snapshot);
  return out;
}

function saveMention(db: Db, messageId: string, mention?: ContactMention): void {
  if (mention)
    db.prepare('UPDATE chat_messages SET contact_mention=? WHERE id=?').run(JSON.stringify(mention), messageId);
}

function requireMessage(db: Db, messageId: string): { chatId: string; depth: number } {
  const row = db
    .prepare<[string], { chat_id: string; depth: number }>(`SELECT chat_id, depth FROM chat_messages WHERE id = ?`)
    .get(messageId);
  if (!row) throw new Error(`No chat message with id ${JSON.stringify(messageId)}`);
  return { chatId: row.chat_id, depth: row.depth };
}

function setHead(db: Db, chatId: string, messageId: string, nowMs: number): void {
  db.prepare(`UPDATE chats SET head_message_id = @messageId, last_active_at = @nowMs WHERE id = @chatId`).run({
    chatId,
    messageId,
    nowMs,
  });
}

/**
 * The first Send: the chat, its first user turn and that turn's context items
 * in ONE transaction. A throw anywhere — a CHECK constraint on a malformed
 * source, say — leaves no chat row behind, which is what the sidebar depends
 * on: a chat with no messages would render as an empty row nobody can delete.
 */
export function createChatWithFirstTurn(
  db: Db,
  args: {
    question: string;
    contextSnapshot?: string | null | undefined;
    mention?: ContactMention | undefined;
    /** Asked from this Contact's page: the link is written in the same transaction (add-contact-ask-and-reply D146). */
    contactId?: string | undefined;
  },
  nowMs: number = Date.now(),
): { chatId: string; userMessageId: string } {
  const chatId = randomUUID();
  const userMessageId = randomUUID();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO chats
         (id, title, title_is_custom, created_at, last_active_at,
          head_message_id, draft, view_anchor_message_id)
       VALUES (@chatId, @title, 0, @nowMs, @nowMs, @userMessageId, '', NULL)`,
    ).run({ chatId, title: chatTitleFromQuestion(args.question), nowMs, userMessageId });
    insertMessageRow(db, {
      id: userMessageId,
      chatId,
      parentId: null,
      depth: 0,
      role: 'user',
      content: args.question,
      status: 'complete',
      nowMs,
      contextSnapshot: args.contextSnapshot,
    });
    saveMention(db, userMessageId, args.mention);
    if (args.contactId !== undefined)
      db.prepare('INSERT INTO chat_contact_links(chat_id, contact_id, linked_at) VALUES (?, ?, ?)').run(
        chatId,
        resolveContactId(db, args.contactId),
        nowMs,
      );
  })();
  return { chatId, userMessageId };
}

/**
 * A follow-up question: a user turn under `parentMessageId` (the head, in
 * every production path), its items, and the head move — one transaction.
 */
export function appendUserTurn(
  db: Db,
  args: {
    chatId: string;
    parentMessageId: string;
    question: string;
    contextSnapshot?: string | null | undefined;
    mention?: ContactMention | undefined;
  },
  nowMs: number = Date.now(),
): { userMessageId: string } {
  const parent = requireMessage(db, args.parentMessageId);
  if (parent.chatId !== args.chatId) {
    throw new Error(`Message ${JSON.stringify(args.parentMessageId)} is not in chat ${JSON.stringify(args.chatId)}`);
  }
  const userMessageId = randomUUID();
  db.transaction(() => {
    insertMessageRow(db, {
      id: userMessageId,
      chatId: args.chatId,
      parentId: args.parentMessageId,
      depth: parent.depth + 1,
      role: 'user',
      content: args.question,
      status: 'complete',
      nowMs,
      contextSnapshot: args.contextSnapshot,
    });
    saveMention(db, userMessageId, args.mention);
    setHead(db, args.chatId, userMessageId, nowMs);
  })();
  return { userMessageId };
}

/**
 * Edit a question: a SIBLING user turn under the same parent, and the head
 * moves to it. The old question, its answer and
 * everything under it stay in the table and come back through `setChatHead`.
 */
export function editUserMessage(
  db: Db,
  args: { messageId: string; question: string; contextSnapshot?: string | null | undefined },
  nowMs: number = Date.now(),
): { userMessageId: string } {
  const original = db
    .prepare<[string], { chat_id: string; parent_id: string | null; depth: number; role: string }>(
      `SELECT chat_id, parent_id, depth, role FROM chat_messages WHERE id = ?`,
    )
    .get(args.messageId);
  if (!original) throw new Error(`No chat message with id ${JSON.stringify(args.messageId)}`);
  if (original.role !== 'user') {
    throw new Error(`Message ${JSON.stringify(args.messageId)} is not a user turn`);
  }
  const userMessageId = randomUUID();
  db.transaction(() => {
    insertMessageRow(db, {
      id: userMessageId,
      chatId: original.chat_id,
      parentId: original.parent_id,
      depth: original.depth,
      role: 'user',
      content: args.question,
      status: 'complete',
      nowMs,
      contextSnapshot: args.contextSnapshot,
    });
    setHead(db, original.chat_id, userMessageId, nowMs);
  })();
  return { userMessageId };
}

/**
 * The empty answer row a stream writes into: status `streaming`, content ''.
 * It becomes the head immediately, so a window that reopens mid-answer walks
 * the branch the stream is on (D64).
 */
export function insertAssistantMessage(
  db: Db,
  args: { parentMessageId: string },
  nowMs: number = Date.now(),
): { assistantMessageId: string; chatId: string } {
  const parent = requireMessage(db, args.parentMessageId);
  const assistantMessageId = randomUUID();
  db.transaction(() => {
    insertMessageRow(db, {
      id: assistantMessageId,
      chatId: parent.chatId,
      parentId: args.parentMessageId,
      depth: parent.depth + 1,
      role: 'assistant',
      content: '',
      status: 'streaming',
      nowMs,
    });
    setHead(db, parent.chatId, assistantMessageId, nowMs);
  })();
  return { assistantMessageId, chatId: parent.chatId };
}

/**
 * Regenerate or Retry: another answer under the same question. Identical to
 * `insertAssistantMessage` — the point of the name is the call site.
 */
export function regenerateAnswer(
  db: Db,
  args: { userMessageId: string },
  nowMs: number = Date.now(),
): { assistantMessageId: string; chatId: string } {
  return insertAssistantMessage(db, { parentMessageId: args.userMessageId }, nowMs);
}

/**
 * A periodic save of the text so far (every 500 ms or 400 characters, D49).
 *
 * Only a `streaming` row is written: a flush scheduled before a cancel must
 * not resurrect the message after `finishAssistantMessage` has recorded the
 * final text. Returns false when nothing was written.
 */
export function flushAssistantContent(db: Db, messageId: string, content: string, nowMs: number = Date.now()): boolean {
  const res = db
    .prepare(
      `UPDATE chat_messages SET content = @content, updated_at = @nowMs
        WHERE id = @messageId AND status = 'streaming'`,
    )
    .run({ messageId, content, nowMs });
  return res.changes > 0;
}

/**
 * The end of a stream: final text, status, finish reason, the route that
 * produced it and its usage, plus `chats.last_active_at`. One transaction, so
 * the sidebar never sees a finished answer on a stale timestamp.
 */
export function finishAssistantMessage(
  db: Db,
  args: FinishAssistantArgs,
  nowMs: number = Date.now(),
): ChatMessage | null {
  const usage = args.usage ?? {};
  db.transaction(() => {
    db.prepare(
      `UPDATE chat_messages
          SET content = @content, status = @status, finish = @finish, error = @error,
              provider = @provider, model_id = @modelId, tier = @tier,
              downgrade_reason = @downgradeReason, input_tokens = @inputTokens,
              output_tokens = @outputTokens, cache_read_tokens = @cacheReadTokens,
              cache_write_tokens = @cacheWriteTokens, citations_removed = @citationsRemoved,
              notice = @notice, updated_at = @nowMs
        WHERE id = @messageId`,
    ).run({
      messageId: args.messageId,
      content: args.content,
      status: args.status,
      finish: args.finish ?? null,
      error: args.error ?? null,
      provider: args.provider ?? null,
      modelId: args.modelId ?? null,
      tier: args.tier ?? null,
      downgradeReason: args.downgradeReason ?? null,
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      cacheReadTokens: usage.cacheReadTokens ?? null,
      cacheWriteTokens: usage.cacheWriteTokens ?? null,
      citationsRemoved: args.citationsRemoved === true ? 1 : 0,
      notice: args.notice ?? null,
      nowMs,
    });
    db.prepare(
      `UPDATE chats SET last_active_at = @nowMs
        WHERE id = (SELECT chat_id FROM chat_messages WHERE id = @messageId)`,
    ).run({ messageId: args.messageId, nowMs });
    cancelRunningToolCalls(db, ' AND message_id=?', args.messageId, nowMs);
  })();
  return getChatMessage(db, args.messageId);
}

/** Switch branches: the "‹ 2/3 ›" switcher, and nothing else, calls this. */
export function setChatHead(db: Db, chatId: string, messageId: string): void {
  const target = requireMessage(db, messageId);
  if (target.chatId !== chatId) {
    throw new Error(`Message ${JSON.stringify(messageId)} is not in chat ${JSON.stringify(chatId)}`);
  }
  // last_active_at is deliberately NOT bumped: reading an old branch is not
  // activity, and reordering the sidebar under the user's cursor is worse than
  // a stale-looking timestamp.
  db.prepare(`UPDATE chats SET head_message_id = ? WHERE id = ?`).run(messageId, chatId);
}

/**
 * The "‹ 2/3 ›" switcher (mcp-tool-ask, after Open WebUI): the sibling
 * `delta` places from `messageId` (in creation order), followed down to its
 * newest descendant, so a switch lands on the end of that branch. Null when
 * there is no such sibling.
 */
export function siblingBranchHead(db: Db, messageId: string, delta: number): string | null {
  const row = db
    .prepare<[string], { chat_id: string; parent_id: string | null }>(
      'SELECT chat_id,parent_id FROM chat_messages WHERE id=?',
    )
    .get(messageId);
  if (!row) return null;
  const siblings = db
    .prepare<[string, string | null], { id: string }>(
      'SELECT id FROM chat_messages WHERE chat_id=? AND parent_id IS ? ORDER BY created_at,rowid',
    )
    .all(row.chat_id, row.parent_id)
    .map((r) => r.id);
  const target = siblings[siblings.indexOf(messageId) + delta];
  if (target === undefined) return null;
  const newestChild = db.prepare<[string], { id: string }>(
    'SELECT id FROM chat_messages WHERE parent_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',
  );
  let head = target;
  for (let child = newestChild.get(head); child; child = newestChild.get(head)) head = child.id;
  return head;
}

export function renameChat(db: Db, chatId: string, title: string): void {
  db.prepare(`UPDATE chats SET title = ?, title_is_custom = 1 WHERE id = ?`).run(title, chatId);
}

/**
 * Cascades to the chat's messages, tool calls, saved copies and their evidence associations and manifests. The
 * source-owned versions and representations they named are the records' own and stay (retain-deleted-source-records).
 */
export function deleteChat(db: Db, chatId: string): void {
  db.prepare(`DELETE FROM chats WHERE id = ?`).run(chatId);
}

/**
 * Boot: an answer whose process died is `interrupted`, not `streaming`
 * (§4.4). Returns how many rows changed. Every other status is left alone —
 * a cancelled or failed answer keeps the state the user already saw.
 */
export function sweepInterruptedChats(db: Db, nowMs: number = Date.now()): number {
  cancelRunningToolCalls(db, '', null, nowMs);
  return db
    .prepare(
      `UPDATE chat_messages SET status = 'interrupted', updated_at = ?
        WHERE status = 'streaming'`,
    )
    .run(nowMs).changes;
}

// ─── Reads ────────────────────────────────────────────────────────────────

export function getChatMessage(db: Db, messageId: string): ChatMessage | null {
  const row = db
    .prepare<[string], MessageDbRow>(`SELECT ${MESSAGE_COLUMNS} FROM chat_messages m WHERE m.id = ?`)
    .get(messageId);
  return row ? mapMessage(row) : null;
}

/**
 * The head branch, oldest first, with the sources attached along it.
 *
 * Three statements: the chat row, the branch's messages, the branch's items.
 * The recursive CTE walks UP from the head, so its cost is the branch length,
 * not the size of the tree.
 */
/** A single frozen source, authorized on the current head branch without loading the chat. */
export function getChatSourceOnHeadBranch(
  db: Db,
  chatId: string,
  itemId: string,
  headMessageId: string,
): ContextItem | null {
  const evidence = itemEvidence(db);
  const row = db
    .prepare<{ chatId: string; itemId: string; headMessageId: string }, ContextItemDbRow>(
      `${HEAD_BRANCH_CTE}
     SELECT i.*, (${REMOVED_SOURCE}) AS source_removed${evidence.columns} FROM chat_context_items i${evidence.joins}
     WHERE i.id=@itemId AND i.chat_id=@chatId
       AND i.message_id IN (SELECT id FROM branch)
       AND EXISTS (SELECT 1 FROM chats WHERE id=@chatId AND head_message_id=@headMessageId)`,
    )
    .get({ chatId, itemId, headMessageId });
  return row ? mapContextItem(row) : null;
}

export function getChat(db: Db, chatId: string): ChatView | null {
  const chat = db
    .prepare<[string], ChatDbRow>(
      `SELECT id, title, title_is_custom, created_at, last_active_at,
              head_message_id, draft, view_anchor_message_id
         FROM chats WHERE id = ?`,
    )
    .get(chatId);
  if (!chat) return null;

  const messageRows = db
    .prepare<{ chatId: string }, MessageDbRow>(
      `${HEAD_BRANCH_CTE}
       SELECT ${MESSAGE_COLUMNS}
         FROM chat_messages m
        WHERE m.id IN (SELECT id FROM branch)
        ORDER BY m.depth ASC`,
    )
    .all({ chatId });

  const evidence = itemEvidence(db);
  const itemRows = db
    .prepare<{ chatId: string }, ContextItemDbRow>(
      `${HEAD_BRANCH_CTE}
       SELECT i.id, i.chat_id, i.message_id, i.content_id, i.source, i.context, i.title,
              i.content_timestamp, i.entry_json, i.body_snapshot, i.origin,
              i.attached_at,i.source_account_id,i.source_record_id,i.source_revision,
              i.tool_call_id,i.sent_as,
              (${REMOVED_SOURCE}) AS source_removed${evidence.columns}
         FROM chat_context_items i${evidence.joins}
        WHERE i.message_id IN (SELECT id FROM branch)
        ORDER BY i.attached_at ASC, i.rowid ASC`,
    )
    .all({ chatId });

  const toolRows = db
    .prepare<{ chatId: string }, ToolCallDbRow>(
      `${HEAD_BRANCH_CTE}
       SELECT t.id,t.message_id,t.seq,t.name,t.arguments_json,t.status,t.error,t.result_text,t.record_ids_json,t.started_at,t.finished_at
         FROM chat_tool_calls t
        WHERE t.message_id IN (SELECT id FROM branch)
        ORDER BY t.started_at ASC, t.seq ASC`,
    )
    .all({ chatId });

  const messages = messageRows.map(mapMessage);
  const summary = chatSummaryFor(db, chat, messages.length);
  return {
    chat: {
      ...summary,
      draft: chat.draft,
      viewAnchorMessageId: chat.view_anchor_message_id,
      headMessageId: chat.head_message_id,
    },
    messages,
    items: itemRows.map(mapContextItem),
    files: listAskFileCitations(
      db,
      chatId,
      messageRows.map((row) => row.id),
    ),
    toolCalls: toolRows.map((row) => mapToolCall(db, row)),
  };
}

function chatSummaryFor(db: Db, chat: ChatDbRow, messageCount: number): ChatSummary {
  const flags = db
    .prepare<
      [string, string, string],
      { has_removed_sources: number; streaming: number; link_contact_id: string | null }
    >(
      `SELECT EXISTS (SELECT 1 FROM chat_context_items i
                                      WHERE i.chat_id = ? AND ${REMOVED_SOURCE}) AS has_removed_sources,
              EXISTS (SELECT 1 FROM chat_messages m
                       WHERE m.chat_id = ? AND m.status = 'streaming') AS streaming,
              (SELECT l.contact_id FROM chat_contact_links l WHERE l.chat_id = ?) AS link_contact_id`,
    )
    .get(chat.id, chat.id, chat.id);
  return {
    id: chat.id,
    title: chat.title,
    titleIsCustom: chat.title_is_custom !== 0,
    lastActiveAt: chat.last_active_at,
    messageCount,
    hasRemovedSources: flags !== undefined && flags.has_removed_sources !== 0,
    streaming: flags !== undefined && flags.streaming !== 0,
    ...linkedContact(db, flags?.link_contact_id ?? null),
  };
}

/**
 * The Contact a linked chat was asked from, as it is now: the raw id followed through merges, and that Contact's
 * current name (add-contact-ask-and-reply D146). Nothing for an unlinked chat or a Contact that no longer exists.
 */
function linkedContact(db: Db, rawContactId: string | null): { contactId?: string; contactName?: string } {
  if (rawContactId === null) return {};
  const contactId = resolveContactId(db, rawContactId);
  const row = stmt(db, 'SELECT display_name FROM contacts WHERE id = ?').get(contactId) as
    { display_name: string } | undefined;
  return row === undefined ? {} : { contactId, contactName: row.display_name };
}

/**
 * The sidebar row's columns over `chats ch` (D51), one statement per page: the message count is the head
 * message's `depth + 1` through a LEFT JOIN, both flags are EXISTS subqueries (the removed-source one served by
 * `idx_chat_context_chat_content`), and the Contact link is one more LEFT JOIN. The caller adds its WHERE, ORDER
 * BY and LIMIT; `mapChatSummaryRow` maps the rows.
 */
export const CHAT_SUMMARY_SELECT = `SELECT ch.id, ch.title, ch.title_is_custom, ch.last_active_at, ch.head_message_id,
              COALESCE(h.depth, -1) + 1 AS message_count,
              EXISTS (SELECT 1 FROM chat_context_items i
                                      WHERE i.chat_id = ch.id AND ${REMOVED_SOURCE}) AS has_removed_sources,
              EXISTS (SELECT 1 FROM chat_messages m
                       WHERE m.chat_id = ch.id AND m.status = 'streaming') AS streaming,
              l.contact_id AS link_contact_id
         FROM chats ch
         LEFT JOIN chat_messages h ON h.id = ch.head_message_id
         LEFT JOIN chat_contact_links l ON l.chat_id = ch.id`;

export function mapChatSummaryRow(db: Db, r: ChatSummaryDbRow): ChatSummary {
  return {
    id: r.id,
    title: r.title,
    titleIsCustom: r.title_is_custom !== 0,
    lastActiveAt: r.last_active_at,
    messageCount: r.message_count,
    hasRemovedSources: r.has_removed_sources !== 0,
    streaming: r.streaming !== 0,
    ...linkedContact(db, r.link_contact_id),
  };
}

/**
 * One page of the sidebar, newest first, keyset-paged on
 * `(last_active_at DESC, id ASC)` — the shape of `idx_chats_last_active`.
 *
 * ONE statement per page, whatever the page size (§2.2): `CHAT_SUMMARY_SELECT`.
 * A per-row follow-up query would be 50 round trips per scroll on a 1,000-chat
 * sidebar; only a linked chat's Contact is resolved per row (the redirect walk
 * and its name, two indexed point reads).
 */
function summaryExcerpt(text: string | null): string | undefined {
  const plain = text
    ?.replace(CITE_RX, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-+*]|\d+\.)\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__|\x60([^\x60]+)\x60/g, '$1$2$3')
    .replace(/\s+/g, ' ')
    .trim();
  return plain ? [...plain].slice(0, 240).join('') : undefined;
}

export function listChats(db: Db, opts: { limit: number; cursor?: string | null }): ChatPage {
  const { limit } = opts;
  if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_LIMIT) {
    throw new Error(`limit must be an integer in (0, ${MAX_LIMIT}], got ${limit}`);
  }
  const cursor = opts.cursor ?? null;
  const after = cursor === null ? null : decodeCursor(cursor);

  const rows = db
    .prepare<
      { lastActiveAt: number | null; id: string | null; limit: number },
      ChatSummaryDbRow & { opening_question: string | null; answer_preview: string | null }
    >(
      `WITH RECURSIVE page AS MATERIALIZED (
        ${CHAT_SUMMARY_SELECT}
        WHERE @lastActiveAt IS NULL
           OR ch.last_active_at < @lastActiveAt
           OR (ch.last_active_at = @lastActiveAt AND ch.id > @id)
        ORDER BY ch.last_active_at DESC, ch.id ASC
        LIMIT @limit
      ), branch(chat_id, id, parent_id, role, status, depth) AS (
        SELECT m.chat_id, m.id, m.parent_id, m.role, m.status, m.depth
          FROM page JOIN chat_messages m ON m.id = page.head_message_id
        UNION ALL
        SELECT m.chat_id, m.id, m.parent_id, m.role, m.status, m.depth
          FROM branch b JOIN chat_messages m ON m.id = b.parent_id AND m.chat_id = b.chat_id
      ), ranked AS (
        SELECT chat_id, id, role,
               ROW_NUMBER() OVER (
                 PARTITION BY chat_id, role ORDER BY CASE role WHEN 'user' THEN depth ELSE -depth END
               ) AS rank
          FROM branch
          WHERE role = 'user' OR (role = 'assistant' AND status = 'complete')
      ), excerpts AS (
        SELECT r.chat_id,
               MAX(CASE r.role WHEN 'user' THEN substr(m.content, 1, 2048) END) AS opening_question,
               MAX(CASE r.role WHEN 'assistant' THEN substr(m.content, 1, 2048) END) AS answer_preview
          FROM ranked r JOIN chat_messages m ON m.id = r.id
          WHERE r.rank = 1
          GROUP BY r.chat_id
      )
      SELECT page.*, excerpts.opening_question, excerpts.answer_preview
        FROM page LEFT JOIN excerpts ON excerpts.chat_id = page.id
        ORDER BY page.last_active_at DESC, page.id ASC`,
    )
    .all({
      lastActiveAt: after === null ? null : after.timestamp,
      id: after === null ? null : after.id,
      limit,
    });

  const mapped: ChatSummary[] = rows.map((row) => {
    const openingQuestion = summaryExcerpt(row.opening_question);
    const answerPreview = summaryExcerpt(row.answer_preview);
    return {
      ...mapChatSummaryRow(db, row),
      ...(openingQuestion ? { openingQuestion } : {}),
      ...(answerPreview ? { answerPreview } : {}),
    };
  });
  const last = mapped.length === limit ? mapped[mapped.length - 1] : undefined;
  return {
    rows: mapped,
    nextCursor: last === undefined ? null : encodeCursor(last.lastActiveAt, last.id),
  };
}

/**
 * Every content id the head branch already holds (D61).
 *
 * Retrieval subtracts these so a follow-up never attaches a second copy of a
 * source the chat already carries. Items set to `included = 0` are included
 * here on purpose: the copy IS in the chat, and re-attaching it would put the
 * body the user removed back into the prompt.
 */
export function contentIdsOnHeadBranch(db: Db, chatId: string): string[] {
  return db
    .prepare<{ chatId: string }, { content_id: string }>(
      `${HEAD_BRANCH_CTE}
       SELECT DISTINCT i.content_id
         FROM chat_context_items i
        WHERE i.chat_id = @chatId AND i.message_id IN (SELECT id FROM branch)
        ORDER BY i.content_id ASC`,
    )
    .all({ chatId })
    .map((r) => r.content_id);
}
