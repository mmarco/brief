/**
 * Test-only: build a slacrawl.db with the captured pinned schema
 * (seeds/slacrawl-fixture/schema.sql) and insert rows the way the slacrawl
 * fork stores them. Production code never imports this.
 */
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SCHEMA = resolve(__dirname, '../../../../seeds/slacrawl-fixture/schema.sql');
const NOW = '2026-10-01T00:00:00Z';

export function createSlacrawlDb(storeDir: string): Database.Database {
  mkdirSync(storeDir, { recursive: true });
  const db = new Database(join(storeDir, 'slacrawl.db'));
  db.pragma('journal_mode = WAL');
  db.exec(readFileSync(SCHEMA, 'utf8'));
  return db;
}

export function addSelf(
  db: Database.Database,
  s: { team: string; user: string; teamName?: string; url?: string },
): void {
  db.prepare(
    `INSERT OR REPLACE INTO brief_self(id,team_id,team_name,team_domain,team_url,enterprise_id,user_id,user_name,updated_at)
    VALUES(1,?,?,?,?,'',?,?,?)`,
  ).run(s.team, s.teamName ?? 'Acme', 'acme', s.url ?? 'https://acme.slack.com/', s.user, 'me', NOW);
}

export interface CatalogInput {
  id: string;
  kind: 'channel' | 'private' | 'im' | 'mpim';
  name?: string;
  user?: string;
  starred?: boolean;
  muted?: boolean;
  priority?: number | null;
  members?: number | null;
  archived?: boolean;
}
export function addCatalog(db: Database.Database, c: CatalogInput): void {
  db.prepare(
    `INSERT OR REPLACE INTO brief_catalog(conversation_id,kind,name,user_id,is_member,is_archived,starred,muted,priority,member_count,updated_at)
    VALUES(?,?,?,?,1,?,?,?,?,?,?)`,
  ).run(
    c.id,
    c.kind,
    c.name ?? '',
    c.user ?? '',
    c.archived ? 1 : 0,
    c.starred ? 1 : 0,
    c.muted ? 1 : 0,
    c.priority ?? null,
    c.members ?? null,
    NOW,
  );
}
export function addCounts(
  db: Database.Database,
  id: string,
  kind: 'channel' | 'im' | 'mpim',
  lastRead: string,
  latest: string,
  mentions = 0,
): void {
  db.prepare(
    `INSERT OR REPLACE INTO brief_counts(conversation_id,kind,last_read,latest,mention_count,has_unreads,updated_at) VALUES(?,?,?,?,?,?,?)`,
  ).run(id, kind, lastRead, latest, mentions, latest > lastRead ? 1 : 0, NOW);
}
export function addSuggestion(
  db: Database.Database,
  id: string,
  fromMe: number,
  mentions: number,
  lastTs: string,
): void {
  db.prepare(
    'INSERT OR REPLACE INTO brief_suggestions(conversation_id,from_me,mentions,last_ts,updated_at) VALUES(?,?,?,?,?)',
  ).run(id, fromMe, mentions, lastTs, NOW);
}
export function addSection(
  db: Database.Database,
  id: string,
  name: string,
  position: number,
  members: readonly string[],
): void {
  db.prepare(
    "INSERT OR REPLACE INTO brief_sections(section_id,name,emoji,type,position,updated_at) VALUES(?,?,'','standard',?,?)",
  ).run(id, name, position, NOW);
  for (const m of members)
    db.prepare('INSERT OR IGNORE INTO brief_section_members(section_id,conversation_id) VALUES(?,?)').run(id, m);
}
export function setVips(db: Database.Database, ids: readonly string[]): void {
  db.prepare("INSERT OR REPLACE INTO brief_prefs(key,value) VALUES('vip_users',?)").run(JSON.stringify(ids));
}

export function addChannel(
  db: Database.Database,
  c: {
    id: string;
    team: string;
    name: string;
    kind: 'public_channel' | 'private_channel' | 'im' | 'mpim';
    user?: string;
    members?: readonly string[];
  },
): void {
  const raw = {
    id: c.id,
    name: c.name,
    ...(c.user ? { user: c.user, is_im: true } : {}),
    ...(c.members ? { members: c.members, is_mpim: true } : {}),
  };
  db.prepare(
    `INSERT OR REPLACE INTO channels(id,workspace_id,name,kind,topic,purpose,is_private,is_archived,is_shared,is_general,raw_json,updated_at)
    VALUES(?,?,?,?,'','',?,0,0,0,?,?)`,
  ).run(c.id, c.team, c.name, c.kind, c.kind === 'public_channel' ? 0 : 1, JSON.stringify(raw), NOW);
}

export interface UserInput {
  id: string;
  team: string;
  name?: string;
  real?: string | null;
  display?: string | null;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  bot?: boolean;
  app?: boolean;
  deleted?: boolean;
  homeTeam?: string;
}
export function addUser(db: Database.Database, u: UserInput): void {
  const raw = {
    id: u.id,
    team_id: u.homeTeam ?? u.team,
    is_app_user: u.app ?? false,
    profile: { email: u.email ?? '', phone: u.phone ?? '' },
  };
  db.prepare(
    `INSERT OR REPLACE INTO users(id,workspace_id,name,real_name,display_name,title,is_bot,is_deleted,raw_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    u.id,
    u.team,
    u.name ?? u.id.toLowerCase(),
    u.real ?? null,
    u.display ?? null,
    u.title ?? null,
    u.bot ? 1 : 0,
    u.deleted ? 1 : 0,
    JSON.stringify(raw),
    NOW,
  );
}

export interface MessageInput {
  channel: string;
  ts: string;
  team: string;
  user?: string | null;
  botId?: string | null;
  text?: string;
  subtype?: string | null;
  threadTs?: string | null;
  replyCount?: number;
  edited?: string | null;
  reactions?: Array<{ name: string; users: string[]; count?: number }>;
  lastRead?: string | null;
  subscribed?: boolean | null;
  mentions?: readonly string[];
  deleted?: boolean;
  files?: Array<{ id: string; name: string; mime?: string; size?: number; mode?: string; url?: string | null }>;
}
export function addMessage(db: Database.Database, m: MessageInput): void {
  const raw: Record<string, unknown> = { type: 'message', ts: m.ts, text: m.text ?? '' };
  if (m.botId) raw.bot_id = m.botId;
  if (m.reactions)
    raw.reactions = m.reactions.map((r) => ({ name: r.name, users: r.users, count: r.count ?? r.users.length }));
  if (m.lastRead !== undefined && m.lastRead !== null) raw.last_read = m.lastRead;
  if (m.subscribed !== undefined && m.subscribed !== null) raw.subscribed = m.subscribed;
  db.prepare(
    `INSERT OR REPLACE INTO messages(channel_id,ts,workspace_id,user_id,subtype,client_msg_id,thread_ts,parent_user_id,text,normalized_text,
    reply_count,latest_reply,edited_ts,deleted_ts,source_rank,source_name,raw_json,updated_at) VALUES(?,?,?,?,?,NULL,?,NULL,?,?,?,NULL,?,?,1,'api-user',?,?)`,
  ).run(
    m.channel,
    m.ts,
    m.team,
    m.user ?? '',
    m.subtype ?? '',
    m.threadTs ?? '',
    m.text ?? '',
    (m.text ?? '').toLowerCase(),
    m.replyCount ?? 0,
    m.edited ?? '',
    m.deleted ? m.ts : '',
    JSON.stringify(raw),
    NOW,
  );
  for (const target of m.mentions ?? [])
    db.prepare(
      "INSERT OR REPLACE INTO message_mentions(channel_id,ts,mention_type,target_id,display_text,updated_at) VALUES(?,?,'user',?,NULL,?)",
    ).run(m.channel, m.ts, target, NOW);
  for (const f of m.files ?? [])
    db.prepare(
      `INSERT OR REPLACE INTO message_files(workspace_id,channel_id,ts,file_id,user_id,name,title,mimetype,mode,size,url_private,url_private_download,raw_json,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'{}',?)`,
    ).run(
      m.team,
      m.channel,
      m.ts,
      f.id,
      m.user ?? '',
      f.name,
      f.name,
      f.mime ?? 'image/png',
      f.mode ?? 'hosted',
      f.size ?? 8,
      f.url === undefined ? `https://files.slack.com/files-pri/${m.team}-${f.id}/${f.name}` : f.url,
      f.url === undefined ? `https://files.slack.com/files-pri/${m.team}-${f.id}/download/${f.name}` : f.url,
      NOW,
    );
}
