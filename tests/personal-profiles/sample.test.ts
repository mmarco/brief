/**
 * add-personal-test-profiles task 3.3: the sample step (design D4) on a generated profile database. The database is
 * made by the project's migrations (`open`) and filled through the source repositories (`seedRecord`) and the Contact
 * projection, in the temporary folder. Addresses use example.com and phone numbers use 555-01xx.
 */
import Database from 'better-sqlite3';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, open, type Db } from '../../src/db/index';
import {
  CONTACT_TARGET,
  contactProjectionStatus,
  stepContactProjection,
} from '../../src/db/contacts/contactProjection';
import { projectionStatus } from '../../src/db/source/sourceProjection';
import { indexAll, seedRecord, withVec } from '../../src/db/rag/testing';
import { whatsappNativeKey } from '../../src/source/payloads/whatsapp';
import { SOURCE_KINDS } from '../../src/source/kinds';
import type { SourcePayload } from '../../src/source/contract';
import {
  SHAPES,
  SampleRefusal,
  sampleDatabase,
  sampleProfile,
  sampleRuleMap,
  shapeRecords,
  type SampleReport,
} from '../../scripts/personal-profiles/sample';
import { SHADOW_PREFIXES } from '../../scripts/personal-profiles/sampleRules';

const FRACTION = 0.2;
const KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 9);

let root = '';
let template = '';

function edit<T extends SourcePayload['source']>(
  _source: T,
  change: (payload: Extract<SourcePayload, { source: T }>) => void,
): (payload: SourcePayload) => void {
  return (payload) => change(payload as Extract<SourcePayload, { source: T }>);
}

const phone = (n: number): string => `+1555555${String(100 + (n % 100)).padStart(4, '0')}`;
const person = (n: number): string => `person${n}@example.com`;

/** Mail threads, chats, notes, calendar series and contact cards with the uncommon shapes of design D4. */
async function buildSource(db: Db): Promise<void> {
  let time = 1_700_000_000_000;
  const html = `<div><table>${'<tr><td><b>cell</b></td><td><a href="https://example.com/">link</a></td></tr>'.repeat(10)}</table></div>`;
  for (const [accountKey, threads] of [
    ['mail-a', 30],
    ['mail-b', 3],
  ] as const)
    for (let t = 0; t < threads; t++) {
      const messages = accountKey === 'mail-a' && t < 3 ? 12 : t < 10 ? 3 : 2;
      for (let m = 0; m < messages; m++)
        seedRecord(db, 'gmail', `${accountKey}-t${t}-m${m}`, {
          accountKey,
          edit: edit('gmail', (p) => {
            p.threadId = `thread-${accountKey}-${t}`;
            p.timestamp = time++;
            p.participants = [
              { role: 'sender', kind: 'email', value: person(t) },
              { role: 'to', kind: 'email', value: `${accountKey}@example.com` },
            ];
            if (accountKey === 'mail-a' && t >= 3 && t < 6)
              p.attachments = [
                {
                  partKey: '2',
                  attachmentId: `att-${t}-${m}`,
                  filename: 'report.pdf',
                  mimeType: 'application/pdf',
                  disposition: 'attachment',
                  contentId: null,
                  size: 1000,
                  bodyFormat: null,
                  charset: null,
                  inlineData: null,
                },
              ];
            if (accountKey === 'mail-a' && t >= 6 && t < 9) {
              p.bodyFormat = 'html';
              p.body = html;
            }
          }),
        });
    }

  for (let c = 0; c < 20; c++) {
    const group = c < 4;
    const chatKey = group ? `12036300000000000${c}@g.us` : `1555555${String(100 + c).padStart(4, '0')}@s.whatsapp.net`;
    const members = (group ? [c, c + 40, c + 60] : [c]).map((n) => ({
      jid: `1555555${String(100 + n).padStart(4, '0')}@s.whatsapp.net`,
      kind: 'phone' as const,
      value: phone(n),
      name: null,
    }));
    for (let m = 0; m < 4; m++)
      seedRecord(db, 'whatsapp', `chat${c}-m${m}`, {
        edit: edit('whatsapp', (p) => {
          p.chatKey = chatKey;
          p.messageId = `chat${c}-m${m}`;
          p.nativeKey = whatsappNativeKey(chatKey, p.messageId);
          p.timestamp = time++;
          p.chat = { kind: group ? 'group' : 'direct', name: `Chat ${c}`, members };
          p.participants = [
            { role: 'sender', self: false, party: members[m % members.length]! },
            {
              role: 'to',
              self: true,
              party: { jid: '15555550199@s.whatsapp.net', kind: 'phone', value: phone(99), name: null },
            },
          ];
          if (c >= 4 && c < 7) p.reactions = [{ emoji: '+1', sender: members[0]!, self: false, createdAt: time }];
          if (c >= 7 && c < 9)
            p.attachments = [
              {
                key: 'media',
                mediaType: 'image',
                mimeType: 'image/jpeg',
                filename: null,
                size: 500,
                caption: null,
                downloadable: true,
                unavailableAt: null,
              },
            ];
        }),
      });
  }

  for (let n = 0; n < 30; n++)
    seedRecord(db, 'apple-notes', `note-${n}`, { edit: edit('apple-notes', (p) => (p.timestamp = time++)) });

  for (let s = 0; s < 14; s++) {
    const series = s < 8;
    for (let e = 0; e < (series ? 3 : 1); e++)
      seedRecord(db, 'google-calendar', `event-${s}-${e}`, {
        edit: edit('google-calendar', (p) => {
          p.seriesId = series ? `series-${s}` : null;
          p.timestamp = time++;
        }),
      });
  }

  for (let k = 0; k < 30; k++)
    seedRecord(db, 'google-contacts', `card${k}`, {
      edit: edit('google-contacts', (p) => {
        p.displayName = `Card ${k}`;
        p.identifiers = [{ label: null, value: person(k), kind: 'email', normalizedValue: person(k) }];
      }),
    });

  // One record of every other source kind, so that each kind's unit and shape statements run on rows.
  for (const kind of SOURCE_KINDS) seedRecord(db, kind, `other-${kind}`);

  // The first pass registers the Contact target; then until record work and identifier work are done, as
  // contactAssociations.test.ts drains them.
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 50 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  withVec(db);
  await indexAll(db);
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-sample-')));
  template = join(root, 'template.db');
  const db = open(template);
  await buildSource(db);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
}, 60_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

let copies = 0;
function copyOfTemplate(): string {
  const dir = join(root, `copy-${++copies}`);
  mkdirSync(dir);
  copyFileSync(template, join(dir, 'brief.db'));
  return dir;
}

function sample(options: Partial<Parameters<typeof sampleDatabase>[1]> = {}): {
  db: Database.Database;
  report: SampleReport;
  dir: string;
} {
  const dir = copyOfTemplate();
  const db = new Database(join(dir, 'brief.db'));
  const report = sampleDatabase(db, { fraction: FRACTION, key: KEY, sourceKinds: SOURCE_KINDS, ...options });
  return { db, report, dir };
}

const count = (db: Database.Database, sql: string, ...args: unknown[]): number =>
  (db.prepare(sql).get(...args) as { n: number }).n;
const ids = (db: Database.Database): string[] =>
  (db.prepare('SELECT id FROM source_records ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);

describe('sampleDatabase', () => {
  it('leaves the indexes as they were: the helper index of the cut goes', () => {
    const source = new Database(template, { readonly: true });
    const schema = (db: Database.Database): unknown[] =>
      db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name NOT LIKE 'rag_vec%' ORDER BY name",
        )
        .all();
    const before = schema(source);
    source.close();
    const { db } = sample();
    expect(schema(db)).toEqual(before);
    db.close();
  });

  it('keeps a share of the rows within 2 points of the fraction', () => {
    const source = new Database(template, { readonly: true });
    const total = count(source, 'SELECT count(*) AS n FROM source_records');
    source.close();
    const { db, report } = sample();
    const kept = count(db, 'SELECT count(*) AS n FROM source_records');
    expect(report.sourceRows).toBe(total);
    expect(report.keptRows).toBe(kept);
    expect(Math.abs(kept / total - FRACTION)).toBeLessThanOrEqual(0.02);
    db.close();
  });

  it('keeps whole conversations and every Contact, account and file that a kept row refers to', () => {
    const source = new Database(template, { readonly: true });
    const { db } = sample();
    // No kept row refers to a removed row by a declared foreign key.
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // Whole conversations: each kept thread, chat and series holds all of its source messages.
    for (const [table, column] of [
      ['gmail_messages', 'thread_id'],
      ['whatsapp_messages', 'chat_jid'],
      ['google_calendar_events', 'series_id'],
    ] as const)
      for (const { key, n } of db
        .prepare(`SELECT ${column} AS key, count(*) AS n FROM ${table} WHERE ${column} IS NOT NULL GROUP BY 1`)
        .all() as Array<{ key: string; n: number }>)
        expect(n, `${table} ${key}`).toBe(count(source, `SELECT count(*) AS n FROM ${table} WHERE ${column}=?`, key));
    // A chat container stays only with a kept message, and each kept message keeps its chat.
    expect(
      count(
        db,
        'SELECT count(*) AS n FROM whatsapp_chats c WHERE NOT EXISTS(SELECT 1 FROM whatsapp_messages m WHERE m.account_id=c.account_id AND m.chat_jid=c.chat_jid)',
      ),
    ).toBe(0);
    expect(
      count(
        db,
        'SELECT count(*) AS n FROM whatsapp_messages m WHERE NOT EXISTS(SELECT 1 FROM whatsapp_chats c WHERE m.account_id=c.account_id AND m.chat_jid=c.chat_jid)',
      ),
    ).toBe(0);
    // Each account holds a kept record; each kept record's account exists.
    expect(
      count(
        db,
        'SELECT count(*) AS n FROM source_accounts a WHERE NOT EXISTS(SELECT 1 FROM source_records r WHERE r.account_id=a.id)',
      ),
    ).toBe(0);
    // Each Contact that a kept participant refers to exists, and no Contact without a kept referrer stays.
    const referenced = `SELECT DISTINCT ci.contact_id FROM source_participant_identifiers p
      JOIN contact_identities ci ON ci.identity_kind=p.identity_kind AND ci.identity_value=p.identity_value
      UNION SELECT contact_id FROM contact_source_cards`;
    expect(
      count(db, `SELECT count(*) AS n FROM (${referenced}) r WHERE r.contact_id NOT IN (SELECT id FROM contacts)`),
    ).toBe(0);
    expect(count(db, `SELECT count(*) AS n FROM contacts WHERE id NOT IN (${referenced})`)).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM contacts')).toBeGreaterThan(0);
    // A kept card of a correspondent of a kept thread stays with it.
    const correspondents = db
      .prepare("SELECT DISTINCT value FROM gmail_message_participants WHERE role='sender'")
      .all() as Array<{ value: string }>;
    for (const { value } of correspondents) {
      const hasCard = count(
        source,
        'SELECT count(*) AS n FROM google_contacts_card_identifiers WHERE normalized_value=?',
        value,
      );
      if (hasCard)
        expect(
          count(db, 'SELECT count(*) AS n FROM google_contacts_card_identifiers WHERE normalized_value=?', value),
          value,
        ).toBe(1);
    }
    // Each attachment row belongs to a kept message.
    expect(
      count(
        db,
        'SELECT count(*) AS n FROM gmail_attachments a WHERE NOT EXISTS(SELECT 1 FROM gmail_messages m WHERE m.record_id=a.record_id)',
      ),
    ).toBe(0);
    // Derived tables are empty; group 5 builds them again.
    expect(count(db, 'SELECT count(*) AS n FROM rag_documents')).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM sqlite_master WHERE name='rag_vec'")).toBe(0);
    source.close();
    db.close();
  });

  it('keeps an Ask chat whose file evidence names only kept records or added files, and removes the others', () => {
    const first = sample();
    const kept = new Set(ids(first.db));
    first.db.close();
    const source = new Database(template, { readonly: true });
    const all = (source.prepare('SELECT id FROM source_records ORDER BY id').all() as Array<{ id: string }>).map(
      (row) => row.id,
    );
    source.close();
    const keptRecord = all.find((id) => kept.has(id))!;
    const removedRecord = all.find((id) => !kept.has(id))!;

    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    const chat = (name: string, recordId: string | null, fileId: string): void => {
      db.prepare('INSERT INTO chats(id,title,created_at,last_active_at) VALUES(?,?,1,1)').run(name, name);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at) VALUES(?,?,0,'assistant','Answer','complete',1,1)",
      ).run(`${name}-m`, name);
      db.prepare(
        "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,started_at) VALUES(?,?,?,0,'search_files','{}','ok',1)",
      ).run(`${name}-c`, name, `${name}-m`);
      db.prepare(
        `INSERT INTO ask_file_evidence(id,tool_call_id,file_id,revision,page,record_id,account_id,source,title,snippet,
          native_text,ocr,description,model,status,sent_at,sent_text) VALUES(?,?,?,'r1',1,?,NULL,'gmail','Plan.pdf','Plan',
          'Plan','','','local','ready',1,'{}')`,
      ).run(`${name}-e`, `${name}-c`, fileId, recordId);
    };
    chat('chat-kept', keptRecord, 'file:gmail:a1');
    chat('chat-removed', removedRecord, 'file:gmail:a2');
    chat('chat-added', null, 'added:f1');
    sampleDatabase(db, { fraction: FRACTION, key: KEY, sourceKinds: SOURCE_KINDS });
    const chats = (db.prepare('SELECT id FROM chats ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
    expect(chats).toEqual(expect.arrayContaining(['chat-added', 'chat-kept']));
    expect(chats).not.toContain('chat-removed');
    const evidence = db.prepare('SELECT id FROM ask_file_evidence ORDER BY id').pluck().all();
    expect(evidence).toEqual(['chat-added-e', 'chat-kept-e']);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });

  it('keeps each listed shape that the source has', () => {
    const { db, report } = sample();
    for (const shape of SHAPES) {
      expect(report.shapes[shape].source, shape).toBeGreaterThan(0);
      expect(report.shapes[shape].kept, shape).toBeGreaterThan(0);
    }
    expect(count(db, 'SELECT count(*) AS n FROM gmail_attachments')).toBeGreaterThan(0);
    expect(count(db, "SELECT count(*) AS n FROM gmail_messages WHERE body_format='html'")).toBeGreaterThan(0);
    expect(count(db, "SELECT count(*) AS n FROM whatsapp_chats WHERE kind='group'")).toBeGreaterThan(0);
    expect(count(db, 'SELECT count(*) AS n FROM whatsapp_reactions')).toBeGreaterThan(0);
    expect(
      count(
        db,
        'SELECT count(*) AS n FROM (SELECT thread_id FROM gmail_messages GROUP BY thread_id HAVING count(*) >= 10)',
      ),
    ).toBeGreaterThan(0);
    // Every account of the source keeps a conversation.
    expect(count(db, "SELECT count(*) AS n FROM source_accounts WHERE account_key='mail-b'")).toBe(1);
    db.close();
  });

  it('keeps the same conversations for one key and different ones for another key', () => {
    const first = sample();
    const second = sample();
    const other = sample({ key: OTHER_KEY });
    expect(ids(first.db)).toEqual(ids(second.db));
    expect(ids(other.db)).not.toEqual(ids(first.db));
    for (const { db } of [first, second, other]) db.close();
  });

  it('removes the source kinds that the decisions leave out, with their accounts', () => {
    const { db } = sample({ sourceKinds: SOURCE_KINDS.filter((kind) => kind !== 'apple-notes') });
    expect(count(db, "SELECT count(*) AS n FROM source_records WHERE kind='apple-notes'")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM source_accounts WHERE source='apple-notes'")).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM apple_notes_accounts')).toBe(0);
    db.close();
  });

  it('stops before any change when a table with rows has no rule', () => {
    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    db.exec(
      "CREATE TABLE unknown_empty(x TEXT); CREATE TABLE unknown_rows(x TEXT); INSERT INTO unknown_rows VALUES('a')",
    );
    const before = count(db, 'SELECT count(*) AS n FROM source_records');
    expect(() => sampleDatabase(db, { fraction: FRACTION, key: KEY, sourceKinds: SOURCE_KINDS })).toThrow(
      SampleRefusal,
    );
    expect(() => sampleDatabase(db, { fraction: FRACTION, key: KEY, sourceKinds: SOURCE_KINDS })).toThrow(
      /unknown_rows/,
    );
    expect(count(db, 'SELECT count(*) AS n FROM source_records')).toBe(before);
    db.prepare('DELETE FROM unknown_rows').run();
    expect(() => sampleDatabase(db, { fraction: FRACTION, key: KEY, sourceKinds: SOURCE_KINDS })).not.toThrow();
    db.close();
  });

  it('refuses a fraction outside (0, 1] and a short key', () => {
    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    for (const fraction of [0, -0.1, 1.5, Number.NaN])
      expect(() => sampleDatabase(db, { fraction, key: KEY, sourceKinds: SOURCE_KINDS })).toThrow(SampleRefusal);
    expect(() => sampleDatabase(db, { fraction: FRACTION, key: Buffer.alloc(4), sourceKinds: SOURCE_KINDS })).toThrow(
      SampleRefusal,
    );
    db.close();
  });
});

describe('sampleDatabase with a date window', () => {
  it('keeps only conversations whose latest activity is in the window', async () => {
    const dir = join(root, `window-${++copies}`);
    mkdirSync(dir);
    const db = open(join(dir, 'brief.db'));
    const day = (date: string, hour = 12): number => Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
    // thread-in: all inside the window. thread-late: one message inside, the latest one after it.
    // thread-early: before the window. thread-edge: its latest message on the last day of the window.
    const threads: Record<string, number[]> = {
      'thread-in': [day('2026-02-03'), day('2026-02-10')],
      'thread-late': [day('2026-02-05'), day('2026-03-02')],
      'thread-early': [day('2025-12-20'), day('2026-01-31', 23)],
      'thread-edge': [day('2026-02-01', 0), day('2026-02-28', 23)],
    };
    for (const [thread, times] of Object.entries(threads))
      times.forEach((time, m) =>
        seedRecord(db, 'gmail', `${thread}-m${m}`, {
          edit: edit('gmail', (p) => {
            p.threadId = thread;
            p.timestamp = time;
          }),
        }),
      );
    const report = sampleDatabase(db, {
      fraction: 1,
      key: KEY,
      sourceKinds: SOURCE_KINDS,
      dateWindow: { from: '2026-02-01', to: '2026-02-28' },
    });
    const kept = (
      db.prepare('SELECT DISTINCT thread_id AS t FROM gmail_messages ORDER BY 1').all() as Array<{ t: string }>
    ).map((row) => row.t);
    expect(kept).toEqual(['thread-edge', 'thread-in']);
    expect(report.keptRows).toBe(4);
    db.close();
  });

  it('applies a window with one side only', () => {
    // The generated threads and chats are on 2023-11-14; the fixture records of each kind have their own times.
    const day = Date.parse('2023-11-14T00:00:00Z');
    const { db } = sample({ fraction: 1, dateWindow: { to: '2023-11-13' } });
    expect(count(db, 'SELECT count(*) AS n FROM gmail_messages WHERE timestamp>=?', day)).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM whatsapp_messages WHERE timestamp>=?', day)).toBe(0);
    // Cards have no time and stay candidates.
    expect(count(db, 'SELECT count(*) AS n FROM google_contacts_cards')).toBeGreaterThan(0);
    db.close();
    const after = sample({ fraction: 1, dateWindow: { from: '2023-11-14' } });
    expect(count(after.db, 'SELECT count(*) AS n FROM gmail_messages WHERE timestamp<?', day)).toBe(0);
    expect(count(after.db, 'SELECT count(*) AS n FROM gmail_messages WHERE timestamp>=?', day)).toBeGreaterThan(50);
    after.db.close();
  });
});

describe('sampleProfile', () => {
  it('removes the files that no kept row names and keeps the named ones', () => {
    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    const attachments = db
      .prepare(
        'SELECT a.id, m.account_id FROM gmail_attachments a JOIN gmail_messages m ON m.record_id=a.record_id ORDER BY a.id',
      )
      .all() as Array<{ id: string; account_id: string }>;
    expect(attachments.length).toBeGreaterThan(1);
    const insert = db.prepare(
      `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,state,phase,relative_path,
        byte_count,digest,attempts,updated_at,requested_at) VALUES(?,?,(SELECT fingerprint FROM gmail_attachments WHERE id=?),
        1,'downloaded','ready',?,4,'digest',0,1,1)
        ON CONFLICT(attachment_id) DO UPDATE SET state='downloaded',phase='ready',relative_path=excluded.relative_path,
          byte_count=4,digest='digest',temp_path=NULL`,
    );
    for (const { id, account_id } of attachments) {
      const relative = `${account_id}/${id}.pdf`;
      insert.run(id, account_id, id, relative);
      mkdirSync(join(dir, 'source-files', 'gmail', account_id), { recursive: true });
      writeFileSync(join(dir, 'source-files', 'gmail', relative), 'file');
    }
    mkdirSync(join(dir, 'source-files', 'gmail', 'orphan'), { recursive: true });
    writeFileSync(join(dir, 'source-files', 'gmail', 'orphan', 'left.pdf'), 'file');
    mkdirSync(join(dir, 'media-previews', 'gmail'), { recursive: true });
    writeFileSync(join(dir, 'media-previews', 'gmail', 'preview.jpg'), 'jpg');
    db.close();

    const report = sampleProfile(dir, { fraction: FRACTION, key: KEY, sourceKinds: SOURCE_KINDS });
    const after = new Database(join(dir, 'brief.db'), { readonly: true });
    const named = after.prepare('SELECT relative_path FROM gmail_attachment_downloads').all() as Array<{
      relative_path: string;
    }>;
    after.close();
    expect(named.length).toBeGreaterThan(0);
    expect(named.length).toBeLessThan(attachments.length);
    for (const { relative_path } of named)
      expect(existsSync(join(dir, 'source-files', 'gmail', relative_path)), relative_path).toBe(true);
    const files = readdirSync(join(dir, 'source-files', 'gmail'), { recursive: true, withFileTypes: true }).filter(
      (entry) => entry.isFile(),
    );
    expect(files.length).toBe(named.length);
    expect(existsSync(join(dir, 'media-previews', 'gmail', 'preview.jpg'))).toBe(false);
    expect(report.removedFiles).toBe(attachments.length - named.length + 2);
  });
});

describe('sample rules', () => {
  it('give every table of the latest schema one rule and name only tables and columns that exist', () => {
    const db = open(':memory:');
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThan(0);
    const tables = (
      db
        .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type<>'view' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{
        name: string;
      }>
    ).map((row) => row.name);
    const rules = sampleRuleMap();
    const missing = tables.filter((name) => !rules[name]);
    expect(missing).toEqual([]);
    const columns = (table: string): string[] =>
      (db.prepare(`SELECT name FROM pragma_table_xinfo(?)`).all(table) as Array<{ name: string }>).map((c) => c.name);
    for (const [name, rule] of Object.entries(rules)) {
      if (rule.runtime) {
        expect(tables, name).not.toContain(name);
        continue;
      }
      expect(tables, name).toContain(name);
      for (const match of rule.match ?? []) {
        expect(columns(name), name).toEqual(expect.arrayContaining([...match.columns]));
        expect(columns(match.table), `${name} -> ${match.table}`).toEqual(expect.arrayContaining([...match.to]));
      }
      // A table that follows its parents must have a declared foreign key or a match.
      if (rule.kind === 'follow' && name !== 'source_records')
        expect(
          (db.prepare('SELECT count(*) AS n FROM pragma_foreign_key_list(?)').get(name) as { n: number }).n +
            (rule.match?.length ?? 0) +
            (rule.sql?.length ?? 0),
          name,
        ).toBeGreaterThan(0);
    }
    expect(Object.keys(SHADOW_PREFIXES)).toEqual(['rag_vec_']);
    db.close();
  });
});

describe('shapeRecords', () => {
  it('names one record of an Inbox conversation for each shape, from a read-only database', () => {
    const db = new Database(template, { readonly: true });
    try {
      const found = shapeRecords(db);
      expect(Object.keys(found).sort()).toEqual([...SHAPES].sort());
      for (const [shape, record] of Object.entries(found)) {
        expect(['gmail', 'whatsapp', 'slack', 'teams', 'imessage', 'apple-mail', 'outlook-mail'], shape).toContain(
          record.source,
        );
        expect(
          count(
            db,
            'SELECT count(*) AS n FROM source_records WHERE id=? AND kind=? AND account_id=?',
            record.recordId,
            record.source,
            record.accountId,
          ),
          shape,
        ).toBe(1);
      }
      // The record of `many-messages` belongs to a conversation of at least MANY_MESSAGES records.
      const many = found['many-messages']!;
      expect(
        count(
          db,
          'SELECT count(*) AS n FROM gmail_messages WHERE thread_id=(SELECT thread_id FROM gmail_messages WHERE record_id=?)',
          many.recordId,
        ),
      ).toBeGreaterThanOrEqual(10);
    } finally {
      db.close();
    }
  });
});
