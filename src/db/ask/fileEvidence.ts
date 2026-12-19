import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { accountInMode } from '../accountMode';
import { readFileEvidence } from '../fileIndex/read';
import { fileCitationId, parseFileCitationId } from '../../shared/web/fileCitation';
import type { SentFile } from '../../mcp/tools/files';
import type { SavedFileCitation } from '../../shared/web/types';

interface FileRow {
  id: string;
  chat_id: string;
  message_id: string;
  file_id: string;
  revision: string;
  page: number;
  record_id: string | null;
  account_id: string | null;
  title: string;
  source: string;
  snippet: string;
  status: string;
  sent_text: string;
}

export function saveToolFiles(db: Db, toolCallId: string, files: readonly SentFile[], now: number): void {
  if (!files.length) return;
  const call = db.prepare('SELECT chat_id,message_id FROM chat_tool_calls WHERE id=?').get(toolCallId) as
    { chat_id: string; message_id: string } | undefined;
  if (!call) throw new Error('Unknown Ask tool call');
  const insert = db.prepare(`INSERT OR IGNORE INTO ask_file_evidence
    (id,tool_call_id,file_id,revision,page,record_id,account_id,source,title,snippet,native_text,ocr,description,model,status,sent_text,sent_at,source_version_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const { evidence, sentText } of files) {
    if (!Number.isSafeInteger(evidence.page) || evidence.page < 1) continue;
    const sent = JSON.parse(sentText) as Record<string, unknown>;
    const textField = (name: string): string => (typeof sent[name] === 'string' ? (sent[name] as string) : '');
    // A changed or purged revision cannot be bound after the tool returns.
    if (!readFileEvidence(db, evidence.id, evidence.revision, evidence.page)) continue;
    const source = evidence.recordId
      ? (db
          .prepare(
            `SELECT v.id FROM source_record_versions v
      JOIN file_index_files f ON f.record_id=v.record_id AND f.record_revision=v.source_revision
      WHERE f.id=? AND f.revision=? ORDER BY v.seq DESC LIMIT 1`,
          )
          .get(evidence.id, evidence.revision) as { id: string } | undefined)
      : undefined;
    if (evidence.recordId && !source) continue;
    insert.run(
      randomUUID(),
      toolCallId,
      evidence.id,
      evidence.revision,
      evidence.page,
      evidence.recordId,
      evidence.accountId,
      evidence.source,
      textField('title'),
      textField('snippet'),
      textField('nativeText'),
      textField('ocr'),
      textField('description'),
      textField('model'),
      textField('status'),
      sentText,
      now,
      source?.id ?? null,
    );
  }
}

function allowed(db: Db, row: FileRow): boolean {
  if (row.account_id && !accountInMode(db, row.account_id)) return false;
  if (
    row.account_id &&
    db.prepare("SELECT 1 FROM source_connections WHERE account_id=? AND phase='deleting'").get(row.account_id)
  )
    return false;
  if (!row.record_id) return true;
  const record = db
    .prepare(
      `SELECT r.state, l.state lifecycle FROM source_records r
    LEFT JOIN source_record_lifecycle l ON l.record_id=r.id WHERE r.id=? AND r.account_id=?`,
    )
    .get(row.record_id, row.account_id) as { state: string; lifecycle: string | null } | undefined;
  return (
    !!record &&
    record.lifecycle !== 'deleted-from-brief' &&
    record.lifecycle !== 'access-lost' &&
    (record.state === 'live' || record.lifecycle === 'deleted-at-source')
  );
}

function saved(db: Db, row: FileRow): SavedFileCitation | null {
  if (!allowed(db, row)) return null;
  return {
    id: row.id,
    chatId: row.chat_id,
    messageId: row.message_id,
    citationId: fileCitationId(row.file_id, row.revision, row.page),
    fileId: row.file_id,
    revision: row.revision,
    page: row.page,
    title: row.title,
    source: row.source,
    snippet: row.snippet,
    status: row.status,
    live: readFileEvidence(db, row.file_id, row.revision, row.page) !== null,
    sentText: row.sent_text,
  };
}

/** Only a citation sent on this chat's current branch can resolve. */
export function readAskFileCitation(
  db: Db,
  chatId: string,
  headMessageId: string,
  citationId: string,
): SavedFileCitation | null {
  const ref = parseFileCitationId(citationId);
  if (!ref) return null;
  const row = db
    .prepare(
      `WITH RECURSIVE branch(id,parent_id) AS (
    SELECT id,parent_id FROM chat_messages WHERE id=? AND chat_id=?
    UNION ALL SELECT m.id,m.parent_id FROM chat_messages m JOIN branch b ON m.id=b.parent_id
  ) SELECT e.*, t.chat_id, t.message_id FROM ask_file_evidence e
    JOIN chat_tool_calls t ON t.id=e.tool_call_id
    WHERE t.chat_id=? AND EXISTS(SELECT 1 FROM chats c WHERE c.id=? AND c.head_message_id=?)
      AND t.message_id IN (SELECT id FROM branch)
      AND e.file_id=? AND e.revision=? AND e.page=?
    ORDER BY t.started_at DESC LIMIT 1`,
    )
    .get(headMessageId, chatId, chatId, chatId, headMessageId, ref.id, ref.revision, ref.page) as FileRow | undefined;
  return row ? saved(db, row) : null;
}

export function listAskFileCitations(db: Db, chatId: string, messageIds: readonly string[]): SavedFileCitation[] {
  if (!messageIds.length) return [];
  const rows = db
    .prepare(
      `SELECT e.*, t.chat_id, t.message_id FROM ask_file_evidence e
    JOIN chat_tool_calls t ON t.id=e.tool_call_id WHERE t.chat_id=?
      AND t.message_id IN (${messageIds.map(() => '?').join(',')})
    ORDER BY t.started_at,e.rowid`,
    )
    .all(chatId, ...messageIds) as FileRow[];
  return rows.flatMap((row) => {
    const item = saved(db, row);
    return item ? [item] : [];
  });
}

/** Replace a stored placeholder with the exact sent bytes, or with no evidence after removal. */
export function materializeFileMarkers(db: Db, toolCallId: string, text: string): string {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ask_file_evidence'").get()) return text;
  const rows = db
    .prepare(
      `SELECT e.*,t.chat_id,t.message_id FROM ask_file_evidence e
    JOIN chat_tool_calls t ON t.id=e.tool_call_id WHERE e.tool_call_id=?`,
    )
    .all(toolCallId) as FileRow[];
  let result = text;
  for (const row of rows) {
    const marker = JSON.stringify(`__brief_file_evidence:${fileCitationId(row.file_id, row.revision, row.page)}__`);
    result = result.replaceAll(marker, allowed(db, row) ? row.sent_text : 'null');
  }
  return result.replace(/"__brief_file_evidence:[^"\s]*__"/g, 'null');
}

export function redactFileEvidence(text: string, files: readonly SentFile[]): string {
  let result = text;
  for (const { evidence, sentText } of files) {
    const marker = JSON.stringify(
      `__brief_file_evidence:${fileCitationId(evidence.id, evidence.revision, evidence.page)}__`,
    );
    result = result.replace(sentText, marker);
  }
  return result;
}
