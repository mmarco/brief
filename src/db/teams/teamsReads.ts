import { observedTeamsParticipants } from './teamsContacts';
import { teamsConversationAttentionOverride } from './teamsAttention';
import type { Db } from '../index';
import type { TeamsConversation, TeamsQuery, TeamsView } from '../../shared/web/teamsView';
import { decodeTeamsMessage } from './store';
import { teamsScope } from './teamsScope';
import { TEAMS_ACCOUNT, TEAMS_FAVORITE_SQL, TEAMS_STAR_SQL, teamsAccountOf } from './teamsAccountSql';

export { teamsScope };

export function readTeamsView(db: Db, input: TeamsQuery): TeamsView {
  const accounts = teamsScope(db).map(({ key, address }) => ({ key, address }));
  const result: TeamsView = { accounts, conversations: [], more: false, messages: [], older: false };
  if (input.catalog) {
    const catalogAccounts = input.account ? accounts.filter((account) => account.key === input.account) : accounts;
    if (!catalogAccounts.length) return result;
    if (input.catalog === 'presence') {
      const held = db.prepare(`SELECT 1 FROM teams_conversations c JOIN teams_messages m USING(account_id,conversation)
      WHERE c.account_id=${TEAMS_ACCOUNT} AND c.accessible=1 AND m.payload IS NOT NULL LIMIT 1`);
      return { ...result, hasMessages: catalogAccounts.some((a) => !!held.get(a.key)) };
    }
    const recent = input.catalog === 'recent';
    // Use the same account-mode fence as the history read. A cursor never grants access.
    const cursor = input.after ?? null;
    if (cursor && (recent || !(db.prepare('SELECT json_valid(?) ok').get(cursor) as { ok: number }).ok)) return result;
    const rows = db
      .prepare(
        `SELECT s.account_key AS account,c.conversation AS id,c.name,c.kind,
      EXISTS(SELECT 1 FROM teams_private_channels p WHERE p.account_id=c.account_id AND p.conversation=c.conversation) AS private, ${TEAMS_FAVORITE_SQL} AS favorite,
      (SELECT MAX(timestamp) FROM teams_messages m WHERE m.account_id=c.account_id AND m.conversation=c.conversation AND m.payload IS NOT NULL) AS newest
      FROM teams_conversations c JOIN source_accounts s ON s.id=c.account_id AND s.source='teams'
      WHERE c.accessible=1 AND s.account_key IN (SELECT value FROM json_each(@accounts))
      ${input.catalog === 'favorites' ? `AND ${TEAMS_FAVORITE_SQL}` : ''}
      AND (@filter = '' OR instr(lower(c.name),lower(@filter))>0)
      AND (@cursor IS NULL OR (c.name COLLATE NOCASE,s.account_key,c.conversation)>
        (json_extract(@cursor,'$[0]'),json_extract(@cursor,'$[1]'),json_extract(@cursor,'$[2]')))
      ${recent ? 'AND newest IS NOT NULL ORDER BY newest DESC,s.account_key,c.conversation LIMIT 15' : 'ORDER BY c.name COLLATE NOCASE,s.account_key,c.conversation LIMIT 51'}`,
      )
      .all({
        accounts: JSON.stringify(catalogAccounts.map((a) => a.key)),
        filter: input.query?.trim() ?? '',
        cursor,
      }) as Array<Omit<TeamsConversation, 'favorite' | 'private'> & { favorite: number; private: number }>;
    result.conversations = rows
      .slice(0, 50)
      .map((row) => ({ ...row, private: !!row.private, favorite: !!row.favorite }));
    result.more = rows.length > 50;
    const last = result.conversations.at(-1);
    if (result.more && last) result.next = JSON.stringify([last.name, last.account, last.id]);
    return result;
  }
  const key = input.account ?? accounts[0]?.key;
  if (!key || !accounts.some((a) => a.key === key)) return result;
  const rows = db
    .prepare(
      `SELECT conversation AS id,name,kind,team_id AS teamId, EXISTS(SELECT 1 FROM teams_private_channels p WHERE p.account_id=c.account_id AND p.conversation=c.conversation) AS private, ${TEAMS_FAVORITE_SQL} AS favorite FROM teams_conversations c
 WHERE account_id=${TEAMS_ACCOUNT} AND accessible=1 AND (? IS NULL OR conversation=?) AND conversation>? AND instr(lower(name),lower(?))>0
 ORDER BY conversation LIMIT 51`,
    )
    .all(
      key,
      input.direct ? (input.conversation ?? null) : null,
      input.direct ? (input.conversation ?? null) : null,
      input.after ?? '',
      input.query ?? '',
    ) as Array<Omit<TeamsConversation, 'favorite' | 'private'> & { favorite: number; private: number }>;
  result.conversations = rows.slice(0, 50).map((row) => ({
    ...row,
    private: !!row.private,
    favorite: !!row.favorite,
  }));
  result.more = rows.length > 50;
  const id = input.conversation;
  if (!id || !result.conversations.some((c) => c.id === id)) return result;
  const root = input.root ?? null;
  if (!root) {
    result.participants = observedTeamsParticipants(db, key, id);
    result.attention = teamsConversationAttentionOverride(db, key, id);
  }
  let before = input.before;
  if (input.around && !before) {
    const target = db
      .prepare(
        `SELECT timestamp AS sentAt FROM teams_messages WHERE account_id=${TEAMS_ACCOUNT} AND conversation=? AND message=? AND parent IS ? AND payload IS NOT NULL`,
      )
      .get(key, id, input.around, root) as { sentAt: number } | undefined;
    if (!target) return result;
    before = db
      .prepare(
        `SELECT timestamp AS sentAt,message AS id FROM teams_messages WHERE account_id=${TEAMS_ACCOUNT} AND conversation=? AND parent IS ? AND payload IS NOT NULL AND (timestamp,message)>(?,?) ORDER BY timestamp,message LIMIT 1 OFFSET 10`,
      )
      .get(key, id, root, target.sentAt, input.around) as TeamsQuery['before'];
    result.newer = !!before;
  }
  type Row = { starred: number; payload: string; name: string | null; replies: number };
  const select = `SELECT m.payload,member.name,${TEAMS_STAR_SQL} AS starred,
 (SELECT count(*) FROM teams_messages r WHERE r.account_id=m.account_id AND r.conversation=m.conversation AND r.parent=m.message AND r.payload IS NOT NULL) replies
 FROM teams_messages m LEFT JOIN teams_members member ON member.account_id=m.account_id AND member.conversation=m.conversation
 AND member.member=json_extract(m.payload,'$.message.author')
 WHERE m.account_id=${TEAMS_ACCOUNT} AND m.conversation=? AND m.payload IS NOT NULL`;
  // The original post is context. Only replies consume the thread cursor.
  const post =
    root === null
      ? undefined
      : (db.prepare(select + ' AND m.parent IS NULL AND m.message=?').get(key, id, root) as Row | undefined);
  const limit = root === null ? 25 : 24;
  const messages = db
    .prepare(
      select +
        ` AND m.parent IS ?
 AND (? IS NULL OR (m.timestamp,m.message)<(?,?))
 ORDER BY m.timestamp DESC,m.message DESC LIMIT ?`,
    )
    .all(key, id, root, before?.sentAt ?? null, before?.sentAt ?? null, before?.id ?? null, limit + 1) as Row[];
  result.older = messages.length > limit;
  const visible = messages.slice(0, limit).reverse();
  if (post) visible.unshift(post);
  const decoded = visible.map((row) => ({ ...row, m: decodeTeamsMessage(row.payload) }));
  const roots = decoded.filter((row) => row.replies > 0).map((row) => row.m.id);
  const summaries = new Map<string, { people: string[]; lastReplyAt: number }>();
  if (roots.length) {
    // Rank people within the visible roots only. A reply may have no held profile.
    const participants = db
      .prepare(
        `WITH authors AS (
      SELECT parent, json_extract(payload,'$.message.author') AS author, MAX(timestamp) AS latest
      FROM teams_messages WHERE account_id=${teamsAccountOf('@account')} AND conversation=@conversation
      AND parent IN (SELECT value FROM json_each(@roots)) AND payload IS NOT NULL
      GROUP BY parent,author
    ), ranked AS (
      SELECT *, row_number() OVER(PARTITION BY parent ORDER BY latest DESC,author) AS pos FROM authors
    )
    SELECT r.parent, r.latest, m.name FROM ranked r LEFT JOIN teams_members m
      ON m.account_id=${teamsAccountOf('@account')} AND m.conversation=@conversation AND m.member=r.author
      WHERE r.pos<=3 ORDER BY r.parent,r.pos`,
      )
      .all({ account: key, conversation: id, roots: JSON.stringify(roots) }) as {
      parent: string;
      latest: number;
      name: string | null;
    }[];
    for (const p of participants) {
      const data = summaries.get(p.parent) ?? { people: [] as string[], lastReplyAt: p.latest };
      if (p.name) data.people.push(p.name);
      summaries.set(p.parent, data);
    }
  }
  result.messages = decoded.map(({ m, ...row }) => {
    const thread = summaries.get(m.id);
    return {
      id: m.id,
      revision: m.revision,
      ...(row.starred ? { starred: true } : {}),
      author: row.name || (id === '48:notes' ? 'You' : 'Unknown sender'),
      sentAt: m.sentAt,
      body: m.body,
      replies: row.replies,
      ...(thread ? { thread: { ...thread, held: row.replies } } : {}),
      reactions: m.reactions.map((r) => r.emoji),
      files: m.files.map((f) => f.name),
      ...(m.files.length ? { fileIds: m.files.map((f) => f.id) } : {}),
    };
  });
  return result;
}
