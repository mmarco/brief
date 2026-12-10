/**
 * The dispatch evidence of WhatsApp text sends in the page (add-browser-session-sources, review 14.1 finding 1). The
 * port records it immediately before its one click; a status read after a worker restart counts only a message that
 * the dispatch did not see. The row goes with its operation.
 */
import type { Db } from '../index';
import { stmt } from '../statements';

export interface WhatsappBrowserDispatch {
  chatJid: string;
  before: string[];
  dispatchedAt: number;
}

/** Throws when the operation already has evidence: an operation has 1 dispatch. */
export function recordWhatsappBrowserDispatch(db: Db, operationId: string, evidence: WhatsappBrowserDispatch): void {
  stmt(
    db,
    'INSERT INTO whatsapp_browser_dispatches(operation_id, chat_jid, before_ids_json, dispatched_at) VALUES (?, ?, ?, ?)',
  ).run(operationId, evidence.chatJid, JSON.stringify(evidence.before), evidence.dispatchedAt);
}

export function getWhatsappBrowserDispatch(db: Db, operationId: string): WhatsappBrowserDispatch | null {
  const row = stmt(
    db,
    'SELECT chat_jid, before_ids_json, dispatched_at FROM whatsapp_browser_dispatches WHERE operation_id = ?',
  ).get(operationId) as { chat_jid: string; before_ids_json: string; dispatched_at: number } | undefined;
  if (!row) return null;
  const before = JSON.parse(row.before_ids_json) as unknown;
  if (!Array.isArray(before) || !before.every((id): id is string => typeof id === 'string')) return null;
  return { chatJid: row.chat_jid, before, dispatchedAt: row.dispatched_at };
}
