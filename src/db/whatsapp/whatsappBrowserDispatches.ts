/** Dispatch evidence. Older operations stored only the list of prior message IDs. */
import type { Db } from '../index';
import { stmt } from '../statements';

export interface WhatsappBrowserDispatch {
  chatJid: string;
  before: string[];
  providerKey?: string;
  dispatchedAt: number;
}

/** Throws when the operation already has evidence: an operation has 1 dispatch. */
export function recordWhatsappBrowserDispatch(db: Db, operationId: string, evidence: WhatsappBrowserDispatch): void {
  stmt(
    db,
    'INSERT INTO whatsapp_browser_dispatches(operation_id, chat_jid, before_ids_json, dispatched_at) VALUES (?, ?, ?, ?)',
  ).run(
    operationId,
    evidence.chatJid,
    JSON.stringify(
      evidence.providerKey ? [{ before: evidence.before, providerKey: evidence.providerKey }] : evidence.before,
    ),
    evidence.dispatchedAt,
  );
}

export function getWhatsappBrowserDispatch(db: Db, operationId: string): WhatsappBrowserDispatch | null {
  const row = stmt(
    db,
    'SELECT chat_jid, before_ids_json, dispatched_at FROM whatsapp_browser_dispatches WHERE operation_id = ?',
  ).get(operationId) as { chat_jid: string; before_ids_json: string; dispatched_at: number } | undefined;
  if (!row) return null;
  const raw = JSON.parse(row.before_ids_json) as unknown;
  // The column is constrained to arrays. A single object also makes older readers fail closed.
  const item: unknown = Array.isArray(raw) && raw.length === 1 ? raw[0] : null;
  const entry = item && typeof item === 'object' && 'before' in item && 'providerKey' in item ? item : null;
  if (entry && (typeof entry.providerKey !== 'string' || !entry.providerKey)) return null;
  const before = entry ? entry.before : raw;
  if (!Array.isArray(before) || !before.every((id): id is string => typeof id === 'string')) return null;
  return {
    chatJid: row.chat_jid,
    before,
    ...(entry ? { providerKey: String(entry.providerKey) } : {}),
    dispatchedAt: row.dispatched_at,
  };
}
