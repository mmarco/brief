/**
 * erase-helper-cached-records, contract: the pinned slacrawl (resources/slacrawl/slacrawl, installed from
 * slacrawl.lock.json) erases one message from an owned store, offline, and no byte of it is left in any file of the
 * store directory, and its identity is recorded in `brief_erasures`, which the fork's write paths honour (its own
 * `internal/store/brief_erase_test.go` proves a later sync or replies write stores nothing). The store is
 * the helper's own `init-store` with rows written the way the helper writes them; the child gets no session, so it
 * cannot reach Slack. `BRIEF_SLACRAWL_CONTRACT_BINARY` points it at another build of the same pin.
 */
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SlacrawlClient } from './slacrawl-client';

const BINARY =
  process.env.BRIEF_SLACRAWL_CONTRACT_BINARY ??
  resolve(
    __dirname,
    process.platform === 'win32' ? '../../../resources/slacrawl/slacrawl.exe' : '../../../resources/slacrawl/slacrawl',
  );
const TEAM = 'T0CONTRACT';
const CHANNEL = 'C0CONTRACT';
const GONE = '1700000000.000100';
const KEEP = '1700000000.000200';
const MARKER = 'contract-marker-5d1e8b-erase-me';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function insertMessage(db: Database.Database, ts: string, text: string): void {
  const info = db
    .prepare(
      `INSERT INTO messages(channel_id,ts,workspace_id,user_id,subtype,client_msg_id,thread_ts,parent_user_id,text,normalized_text,
       reply_count,latest_reply,edited_ts,deleted_ts,source_rank,source_name,raw_json,updated_at)
       VALUES(?,?,?,'U1','',NULL,'',NULL,?,?,0,NULL,'','',1,'api-user',?,'2026-10-19T00:00:00Z')`,
    )
    .run(CHANNEL, ts, TEAM, text, text.toLowerCase(), JSON.stringify({ type: 'message', ts, text }));
  db.prepare('INSERT INTO message_fts(rowid,message_key,content) VALUES(?,?,?)').run(
    info.lastInsertRowid,
    `${CHANNEL}|${ts}`,
    text.toLowerCase(),
  );
}

function ownedStore(): string {
  const store = mkdtempSync(join(tmpdir(), 'brief-slacrawl-erase-'));
  dirs.push(store);
  const db = join(store, 'slacrawl.db');
  const init = spawnSync(BINARY, ['brief', 'init-store', '--db', db], { env: { PATH: '/usr/bin:/bin' } });
  expect(init.status).toBe(0);
  const w = new Database(db);
  try {
    w.prepare(
      "INSERT INTO brief_self(id,team_id,team_name,user_id,updated_at) VALUES(1,?,'Team','U0ME','2026-10-19T00:00:00Z')",
    ).run(TEAM);
    insertMessage(w, KEEP, 'an unrelated message stays');
    insertMessage(w, GONE, `${MARKER} body`);
  } finally {
    w.close();
  }
  return store;
}

/** The files under the store directory (database, WAL, helper home) whose raw bytes contain `marker`. */
function filesHolding(dir: string, marker: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (readFileSync(p).includes(marker)) out.push(p.slice(dir.length + 1));
    }
  };
  walk(dir);
  return out;
}

describe.skipIf(!existsSync(BINARY))('slacrawl brief erase-message (pinned helper contract)', () => {
  it('erases the message, keeps the rest, and records its suppression', async () => {
    const store = ownedStore();
    expect(filesHolding(store, MARKER)).not.toEqual([]);
    const client = new SlacrawlClient({ binaryPath: BINARY, storeDir: store });
    const target = { teamId: TEAM, conversationId: CHANNEL, ts: GONE };
    expect(await client.eraseMessage(target)).toMatchObject({ erased: true });
    expect(filesHolding(store, MARKER)).toEqual([]);

    const r = new Database(join(store, 'slacrawl.db'));
    try {
      const texts = (r.prepare('SELECT ts,text FROM messages ORDER BY ts').all() as { ts: string; text: string }[]).map(
        (m) => m.ts,
      );
      expect(texts).toEqual([KEEP]);
      expect(r.prepare('SELECT count(*) n FROM brief_erasures WHERE channel_id=? AND ts=?').get(CHANNEL, GONE)).toEqual(
        { n: 1 },
      );
    } finally {
      r.close();
    }
    // Idempotent: a second erase finds nothing and still succeeds.
    expect(await client.eraseMessage(target)).toMatchObject({ erased: false });
  });

  it('refuses another workspace before touching the store', async () => {
    const store = ownedStore();
    const client = new SlacrawlClient({ binaryPath: BINARY, storeDir: store });
    await expect(client.eraseMessage({ teamId: 'T0OTHER', conversationId: CHANNEL, ts: GONE })).rejects.toThrow();
    expect(filesHolding(store, MARKER)).not.toEqual([]);
  });
});
