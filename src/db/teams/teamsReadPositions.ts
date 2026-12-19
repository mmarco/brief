import type { Db } from '../index';
import { TeamsStore } from './store';
import { teamsAccountId } from './teamsSourceAccounts';
import { expireChatReads, observeChatRead } from '../inbox/chatReadObservations';
import { inboxReadBounds } from '../../shared/web/inboxDateRange';
import { readAtPosition, type ChatPosition } from '../../connectors/teams/readPositions';

interface Flag {
  conversation: string;
  id: string;
  sentAt: number;
  author: string;
  read: boolean;
}
export interface TeamsReadPass {
  accountKey: string;
  selected: readonly string[];
  positions: ReadonlyMap<string, ChatPosition>;
  flags: readonly Flag[];
  observedAt: number;
  from?: number;
  now: () => number;
  current: () => boolean;
}
interface Held {
  record_id: string;
  message: string;
  timestamp: number;
  kind: string;
  author: string;
  prior: number | null;
}
const RECENT = 10;
const OLDER_BUDGET = 250;
type Cursor = Pick<Held, 'timestamp' | 'record_id'> & { id: string };

// Only the scan key survives a yield. Each pass verifies the member and positions again.
function readCursor(store: TeamsStore): Cursor | null {
  const value = store.checkpoint('read-pass');
  if (!value) return null;
  try {
    const key = JSON.parse(value) as Cursor | null;
    if (key && typeof key.id === 'string' && Number.isSafeInteger(key.timestamp) && typeof key.record_id === 'string')
      return key;
  } catch {
    // An invalid checkpoint restarts the scan without affecting history or content.
  }
  return null;
}

function resolveRead(r: Held, id: string, position: ChatPosition | undefined, flag: Flag | undefined) {
  if (flag) return flag.author === r.author && flag.sentAt === r.timestamp ? flag.read : undefined;
  if (position?.id !== id || !['direct', 'group', 'meeting'].includes(r.kind)) return undefined;
  const read = readAtPosition(position, r.message, r.timestamp);
  // Do not reverse an individual read from a receding ordinary position.
  if (read === false && r.prior === 1 && position.marked !== r.timestamp) return undefined;
  return read;
}

/** Revisit even records missing from this cache batch. */
export function reconcileTeamsReadPositions(db: Db, pass: TeamsReadPass): number {
  const account = teamsAccountId(db, pass.accountKey);
  if (!account || !pass.current()) return 0;
  const bounds = inboxReadBounds(pass.observedAt);
  const selected = new Set(pass.selected);
  const flags = new Map<string, Map<string, Flag>>();
  for (const f of pass.flags) {
    const group = flags.get(f.conversation) ?? new Map<string, Flag>();
    group.set(f.id, f);
    flags.set(f.conversation, group);
  }
  const eligible = (
    index: '' | 'INDEXED BY teams_chat_history',
  ) => `SELECT m.record_id,m.message,m.timestamp,c.kind,json_extract(m.payload,'$.message.author') author,
 coalesce(o.read,json_extract(m.payload,'$.message.read')) prior
 FROM teams_messages m ${index}
 JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation AND c.accessible=1
 JOIN source_records r ON r.id=m.record_id AND r.state='live'
 LEFT JOIN chat_read_observations o ON o.record_id=m.record_id
 WHERE m.account_id=? AND m.conversation=? AND m.timestamp>=? AND m.timestamp<?
 AND m.direction='incoming' AND m.payload IS NOT NULL`;
  const explicit = db.prepare(eligible('') + ' AND m.message IN (SELECT value FROM json_each(?))');
  const page = db.prepare(
    eligible('INDEXED BY teams_chat_history') +
      `
 AND (m.timestamp,m.record_id)<(?,?)
 ORDER BY m.timestamp DESC,m.record_id DESC LIMIT ?`,
  );
  expireChatReads(db, account, pass.now());
  let changed = 0;
  const save = db.transaction((rows: Held[], id: string) => {
    const position = pass.positions.get(id);
    const now = pass.now();
    for (const r of rows) {
      const read = resolveRead(r, id, position, flags.get(id)?.get(r.message));
      if (read !== undefined && observeChatRead(db, account, r.record_id, read, pass.observedAt, now)) changed++;
    }
  });
  const store = new TeamsStore(db, pass.accountKey);
  const cursor = readCursor(store);
  const from = Math.max(bounds.from, pass.from ?? 0);
  // A fresh per-message flag may disappear from the next batch. Apply it even outside the scan page.
  for (const [id, group] of flags) {
    if (selected.size && !selected.has(id)) continue;
    const ids = [...group.keys()];
    for (let i = 0; i < ids.length; i += OLDER_BUDGET) {
      if (!pass.current()) return changed;
      const rows = explicit.all(
        account,
        id,
        from,
        bounds.before,
        JSON.stringify(ids.slice(i, i + OLDER_BUDGET)),
      ) as Held[];
      if (!pass.current()) return changed;
      save(rows, id);
    }
  }
  const tails: Cursor[] = [];
  for (const id of [...pass.positions.keys()].sort()) {
    if (selected.size && !selected.has(id)) continue;
    if (!pass.current()) return changed;
    const rows = page.all(account, id, from, bounds.before, bounds.before, '', RECENT) as Held[];
    if (!rows.length) continue;
    if (!pass.current()) return changed;
    save(rows, id);
    if (rows.length < RECENT || (cursor && id < cursor.id)) continue;
    const { timestamp, record_id } = rows[RECENT - 1]!;
    tails.push(cursor?.id === id ? cursor : { id, timestamp, record_id });
  }
  // A single shared budget limits older work even when several chats have a long history.
  let remaining = OLDER_BUDGET;
  for (const key of tails) {
    if (!pass.current()) return changed;
    const rows = page.all(account, key.id, from, bounds.before, key.timestamp, key.record_id, remaining) as Held[];
    if (!rows.length) continue;
    if (!pass.current()) return changed;
    save(rows, key.id);
    remaining -= rows.length;
    if (remaining === 0) {
      const { timestamp, record_id } = rows[rows.length - 1]!;
      store.putRunMarker('read-pass', JSON.stringify({ id: key.id, timestamp, record_id }));
      return changed;
    }
  }
  if (cursor && pass.current()) store.putRunMarker('read-pass', '');
  return changed;
}
