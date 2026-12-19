/**
 * add-personal-test-profiles task 4.6: the anonymize step (design D5 to D7) on a generated profile copy in the
 * temporary folder. The test plants a marker in every `pseudonym`, `text` and `drop` column of every table that is not
 * derived, in an attachment file, in a settings file and in a deleted row, and then searches the raw bytes of the result
 * for each marker. Addresses use example.com and example.org; phone numbers use 555-01xx.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectFileIndexOff } from './fileIndexPolicy';
import { open, type Db } from '../../src/db/index';
import {
  CONTACT_TARGET,
  contactProjectionStatus,
  stepContactProjection,
} from '../../src/db/contacts/contactProjection';
import { projectionStatus } from '../../src/db/source/sourceProjection';
import { indexAll, seedRecord, withVec } from '../../src/db/rag/testing';
import { SOURCE_KINDS } from '../../src/source/kinds';
import type { SourcePayload } from '../../src/source/contract';
import { whatsappNativeKey } from '../../src/source/payloads/whatsapp';
import {
  ColumnClassRefusal,
  isDerivedTable,
  resolveColumn,
  schemaTables,
} from '../../scripts/personal-profiles/columnClasses';
import { anonymizeDatabase, anonymizeProfile } from '../../scripts/personal-profiles/anonymize';
import { Pseudonymizer } from '../../scripts/personal-profiles/pseudonym';

const KEY = Buffer.alloc(32, 11);
let root = '';
let template = '';

function edit<T extends SourcePayload['source']>(
  _source: T,
  change: (payload: Extract<SourcePayload, { source: T }>) => void,
): (payload: SourcePayload) => void {
  return (payload) => change(payload as Extract<SourcePayload, { source: T }>);
}
const person = (n: number): string => `person${n}@example.com`;

async function buildSource(db: Db): Promise<void> {
  let time = 1_765_000_000_000;
  for (let t = 0; t < 3; t++)
    for (let m = 0; m < 2; m++)
      seedRecord(db, 'gmail', `t${t}-m${m}`, {
        edit: edit('gmail', (p) => {
          p.threadId = `thread-${t}`;
          p.timestamp = time++;
          p.participants = [
            { role: 'sender', kind: 'email', value: person(t) },
            { role: 'to', kind: 'email', value: 'owner@example.com' },
          ];
          if (t === 0) {
            p.bodyFormat = 'html';
            p.body = '<div><p>Quarterly <a href="https://www.example.org/plan">plan</a></p></div>';
          }
          if (t === 1)
            p.attachments = [
              {
                partKey: '2',
                attachmentId: `att-${m}`,
                filename: 'Quarterly plan.pdf',
                mimeType: 'application/pdf',
                disposition: 'attachment',
                contentId: null,
                size: 1000,
                bodyFormat: null,
                charset: null,
                inlineData: null,
              },
            ];
        }),
      });
  const members = [0, 1, 2].map((n) => ({
    jid: `1202555010${n}@s.whatsapp.net`,
    kind: 'phone' as const,
    value: `+1202555010${n}`,
    name: null,
  }));
  for (let m = 0; m < 3; m++)
    seedRecord(db, 'whatsapp', `chat-m${m}`, {
      edit: edit('whatsapp', (p) => {
        p.chatKey = '120363000000000001@g.us';
        p.messageId = `chat-m${m}`;
        p.nativeKey = whatsappNativeKey(p.chatKey, p.messageId);
        p.timestamp = time++;
        p.chat = { kind: 'group', name: 'Planning group', members };
        p.participants = [{ role: 'sender', self: false, party: members[m]! }];
      }),
    });
  seedRecord(db, 'google-contacts', 'card0', {
    edit: edit('google-contacts', (p) => {
      p.displayName = 'Card Person';
      p.identifiers = [{ label: null, value: person(0), kind: 'email', normalizedValue: person(0) }];
    }),
  });
  for (const kind of SOURCE_KINDS) seedRecord(db, kind, `other-${kind}`);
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
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-anonymize-')));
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

const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  pk: number;
  hidden: number;
}

/** A marker value in the form that the column's class reads. */
function markerValue(table: string, column: string, marker: string): { value: string; ref?: [string, string] } {
  const rule = resolveColumn(table, column)!;
  if (rule.class === 'drop') return { value: marker };
  if (rule.class === 'pseudonym') {
    if (rule.refColumn) return { value: `${marker}@example.org`, ref: [rule.refColumn, 'email'] };
    if (rule.kind === 'url') return { value: `https://${marker}.example.org/${marker}` };
    if (rule.kind === 'email') return { value: `${marker}@example.org` };
    if (rule.kind === 'domain') return { value: `${marker}.example.org` };
    return { value: marker };
  }
  if (rule.refColumn) return { value: `<p>${marker} body</p>`, ref: [rule.refColumn, 'html'] };
  switch (rule.format) {
    case 'html':
      return { value: `<p>${marker}</p>` };
    case 'markdown':
      return { value: `**${marker}** text` };
    case 'json':
      return { value: JSON.stringify({ note: `${marker} text`, nested: [{ name: marker }] }) };
    case 'file':
      return { value: `${marker}.pdf` };
    case 'path':
      return { value: `${marker}/${marker}.pdf` };
    case 'mailbox':
      return { value: `imap://${marker}/${marker}/Sent%20Messages` };
    default:
      return { value: `${marker} text` };
  }
}

/** Plants one marker in each pseudonym, text and drop column of each table that is not derived. */
function plantMarkers(db: Database.Database): { markers: string[]; failures: string[] } {
  const markers: string[] = [];
  const failures: string[] = [];
  db.pragma('foreign_keys = OFF');
  db.pragma('ignore_check_constraints = ON');
  const triggers = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL")
    .all() as Array<{
    name: string;
    sql: string;
  }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${q(name)}`);
  const types = new Map(
    (
      db.prepare("SELECT name, type, wr FROM pragma_table_list WHERE schema='main'").all() as Array<{
        name: string;
        type: string;
        wr: number;
      }>
    ).map((row) => [row.name, row]),
  );
  for (const table of schemaTables(db as unknown as Db)) {
    if (isDerivedTable(table) || types.get(table)?.type !== 'table') continue;
    const columns = (db.prepare('SELECT * FROM pragma_table_xinfo(?)').all(table) as ColumnInfo[]).filter(
      (c) => c.hidden === 0,
    );
    const set = new Map<string, string>();
    for (const column of columns) {
      const rule = resolveColumn(table, column.name)!;
      if (rule.class !== 'pseudonym' && rule.class !== 'text' && rule.class !== 'drop') continue;
      const marker = `zqxmk${String(markers.length).padStart(4, '0')}`;
      markers.push(marker);
      const { value, ref } = markerValue(table, column.name, marker);
      set.set(column.name, value);
      if (ref) set.set(ref[0], ref[1]);
    }
    if (set.size === 0) continue;
    try {
      const withoutRowid = types.get(table)!.wr === 1;
      const pk = columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
      const first = (
        withoutRowid
          ? db
              .prepare(`SELECT ${pk.map((c) => q(c.name)).join(',')} FROM ${q(table)} LIMIT 1`)
              .raw()
              .get()
          : db
              .prepare(`SELECT rowid FROM ${q(table)} LIMIT 1`)
              .raw()
              .get()
      ) as unknown[] | undefined;
      if (first) {
        const where = withoutRowid ? pk.map((c) => `${q(c.name)}=?`).join(' AND ') : 'rowid=?';
        db.prepare(`UPDATE ${q(table)} SET ${[...set.keys()].map((c) => `${q(c)}=?`).join(',')} WHERE ${where}`).run(
          ...set.values(),
          ...first,
        );
      } else {
        const values = columns.map((c) => set.get(c.name) ?? (/INT|REAL/i.test(c.type) ? 1 : 'k1'));
        db.prepare(
          `INSERT INTO ${q(table)}(${columns.map((c) => q(c.name)).join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
        ).run(...values);
      }
    } catch (error) {
      failures.push(`${table}: ${(error as Error).message}`);
    }
  }
  for (const { sql } of triggers) db.exec(sql);
  db.pragma('ignore_check_constraints = OFF');
  return { markers, failures };
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

describe('anonymizeProfile', () => {
  it('leaves no planted marker in the database file, the data folders or deleted rows', async () => {
    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    const { markers, failures } = plantMarkers(db);
    expect(failures).toEqual([]);
    expect(markers.length).toBeGreaterThan(500);

    // A deleted row: its bytes stay in a free page until VACUUM.
    const recordId = (db.prepare('SELECT record_id FROM gmail_messages LIMIT 1').get() as { record_id: string })
      .record_id;
    db.prepare(
      "INSERT INTO gmail_message_headers(record_id,ordinal,name,value) VALUES(?,999,'X-Test','zqxdeletedrow')",
    ).run(recordId);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.prepare('DELETE FROM gmail_message_headers WHERE ordinal=999').run();
    db.pragma('wal_checkpoint(TRUNCATE)');

    // An attachment file with a downloaded job.
    const attachment = db
      .prepare(
        'SELECT a.id, m.account_id FROM gmail_attachments a JOIN gmail_messages m ON m.record_id=a.record_id LIMIT 1',
      )
      .get() as { id: string; account_id: string };
    const relativePath = `${attachment.account_id}/Quarterly zqxfilename.pdf`;
    const fileBytes = Buffer.from(`%PDF-1.4\n% zqxfilecontent ${'zqxfilecontent '.repeat(200)}\n%%EOF\n`);
    db.prepare(
      `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,state,phase,relative_path,
        byte_count,digest,attempts,updated_at,requested_at) VALUES(?,?,(SELECT fingerprint FROM gmail_attachments WHERE id=?),
        1,'downloaded','ready',?,?,'digest',0,1,1)
        ON CONFLICT(attachment_id) DO UPDATE SET state='downloaded',phase='ready',relative_path=excluded.relative_path,
          byte_count=excluded.byte_count,digest='digest',temp_path=NULL`,
    ).run(attachment.id, attachment.account_id, attachment.id, relativePath, fileBytes.length);
    // The file index of that attachment: a page, a chunk and, by the chunk trigger, its full-text index entry.
    db.prepare(
      `INSERT INTO file_index_files(id,revision,source,account_id,attachment_id,record_id,digest,title,mime,state)
        SELECT 'file:gmail:'||a.id,'1:digest','gmail',?,a.id,a.record_id,'digest','zqxfileindex.pdf','application/pdf','done'
        FROM gmail_attachments a WHERE a.id=?`,
    ).run(attachment.account_id, attachment.id);
    const page = db
      .prepare(
        `INSERT INTO file_index_pages(file_id,page,native,ocr,description,model,status,indexed_at)
          VALUES(?,1,'zqxfileindex native','zqxfileindex ocr','zqxfileindex description','local','ready',1)`,
      )
      .run(`file:gmail:${attachment.id}`).lastInsertRowid;
    db.prepare("INSERT INTO file_index_chunks(page_id,field,text) VALUES(?,'ocr','zqxfileindex chunk')").run(page);
    db.prepare("INSERT INTO file_index_usage VALUES('2026-12',2)").run();
    expect(
      (
        db.prepare("SELECT count(*) AS n FROM file_index_fts WHERE file_index_fts MATCH 'zqxfileindex'").get() as {
          n: number;
        }
      ).n,
    ).toBe(1);
    db.close();
    mkdirSync(join(dir, 'source-files', 'gmail', attachment.account_id), { recursive: true });
    writeFileSync(join(dir, 'source-files', 'gmail', relativePath), fileBytes);
    mkdirSync(join(dir, 'connector-state'), { recursive: true });
    writeFileSync(join(dir, 'connector-state', 'settings.json'), JSON.stringify({ note: 'zqxsettings value' }));
    mkdirSync(join(dir, 'media-previews', 'gmail'), { recursive: true });
    writeFileSync(join(dir, 'media-previews', 'gmail', 'zqxpreview.jpg'), 'zqxpreview');
    writeFileSync(
      join(dir, 'preferences.json'),
      JSON.stringify({ workDomains: ['zqxwork.example.org'], theme: 'dark' }),
    );
    const planted = readFileSync(join(dir, 'brief.db'));
    expect(planted.includes(Buffer.from('zqxdeletedrow'))).toBe(true);
    expect(markers.filter((marker) => !planted.includes(Buffer.from(marker)))).toEqual([]);

    const report = await anonymizeProfile(dir, { key: KEY });
    expect(report.rows).toBeGreaterThan(0);
    expect(existsSync(join(dir, 'brief.db-wal'))).toBe(false);
    expect(existsSync(join(dir, 'brief.db-shm'))).toBe(false);

    const bytes = readFileSync(join(dir, 'brief.db'));
    const found = [...markers, 'zqxdeletedrow', 'zqxfile'].filter((marker) => bytes.includes(Buffer.from(marker)));
    expect(found).toEqual([]);
    const files = filesUnder(dir).filter((path) => !path.endsWith('brief.db'));
    for (const path of files) {
      expect(relative(dir, path)).not.toMatch(/zqx/);
      expect(readFileSync(path).includes(Buffer.from('zqx')), relative(dir, path)).toBe(false);
    }
    expect(existsSync(join(dir, 'media-previews'))).toBe(false);
    // Keys that the app does not write are unknown, and an unknown key goes (fail closed).
    expect(JSON.parse(readFileSync(join(dir, 'preferences.json'), 'utf8'))).toEqual({});

    // The attachment's row names the generated file, with its size and digest.
    const after = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(after.pragma('integrity_check', { simple: true })).toBe('ok');
    const job = after
      .prepare('SELECT relative_path, byte_count, digest FROM gmail_attachment_downloads WHERE attachment_id=?')
      .get(attachment.id) as { relative_path: string; byte_count: number; digest: string };
    const generated = readFileSync(join(dir, 'source-files', 'gmail', job.relative_path));
    expect(job.relative_path.startsWith(`${attachment.account_id}/`)).toBe(true);
    expect(job.relative_path.endsWith('.pdf')).toBe(true);
    expect(job.byte_count).toBe(generated.length);
    expect(job.digest).toBe(createHash('sha256').update(generated).digest('hex'));
    expect(generated.subarray(0, 5).toString()).toBe('%PDF-');
    // Derived tables are empty.
    expect((after.prepare('SELECT count(*) AS n FROM rag_documents').get() as { n: number }).n).toBe(0);
    // The source's file index policy is replaced by the routine's "off" policy.
    expectFileIndexOff(join(dir, 'brief.db'));
    for (const table of ['file_index_files', 'file_index_pages', 'file_index_chunks', 'file_index_usage'])
      expect((after.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, table).toBe(0);
    expect(
      (
        after.prepare("SELECT count(*) AS n FROM file_index_fts WHERE file_index_fts MATCH 'zqxfileindex'").get() as {
          n: number;
        }
      ).n,
    ).toBe(0);
    after.close();
  }, 60_000);

  it('gives one person one substitute in every table and moves times by the fixture offset', async () => {
    const dir = copyOfTemplate();
    const source = new Database(join(dir, 'brief.db'), { readonly: true });
    const before = source.prepare('SELECT record_id, timestamp FROM gmail_messages ORDER BY record_id').all() as Array<{
      record_id: string;
      timestamp: number;
    }>;
    source.close();
    await anonymizeProfile(dir, { key: KEY });
    const p = new Pseudonymizer(KEY);
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const address = p.value('email', person(0));
    const count = (sql: string): number => (db.prepare(sql).get(address) as { n: number }).n;
    expect(count('SELECT count(*) AS n FROM gmail_message_participants WHERE value=?')).toBeGreaterThan(0);
    expect(count("SELECT count(*) AS n FROM contact_identities WHERE identity_kind='email' AND identity_value=?")).toBe(
      1,
    );
    expect(count('SELECT count(*) AS n FROM google_contacts_card_identifiers WHERE normalized_value=?')).toBe(1);
    expect(
      count(
        "SELECT count(*) AS n FROM source_participant_identifiers WHERE identity_kind='email' AND identity_value=?",
      ),
    ).toBeGreaterThan(0);
    const phone = p.value('phone', '+12025550100');
    expect(
      (
        db
          .prepare('SELECT count(*) AS n FROM whatsapp_chat_members WHERE value=? AND jid=?')
          .get(phone, `${phone.slice(1)}@s.whatsapp.net`) as {
          n: number;
        }
      ).n,
    ).toBe(1);
    const afterTimes = db.prepare('SELECT record_id, timestamp FROM gmail_messages ORDER BY record_id').all() as Array<{
      record_id: string;
      timestamp: number;
    }>;
    expect(afterTimes.map((row) => row.timestamp)).toEqual(before.map((row) => p.time.number(row.timestamp)));
    expect(afterTimes.filter((row, i) => row.timestamp === before[i]!.timestamp + p.time.offsetMs).length).toBe(6);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  }, 60_000);

  it('gives mail draft files and added knowledge files the size and digest of their generated files', async () => {
    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    db.pragma('foreign_keys = OFF');
    const account = (db.prepare("SELECT id FROM source_accounts WHERE source='gmail' LIMIT 1").get() as { id: string })
      .id;
    const draft = '0b0c0d0e-0000-4000-8000-000000000001';
    const storageKey = '0b0c0d0e-0000-4000-8000-000000000002';
    const knowledgeId = '0b0c0d0e-0000-4000-8000-000000000003';
    const composeBytes = Buffer.from(`%PDF-1.4\n% zqxcompose ${'zqxcompose '.repeat(300)}\n%%EOF\n`);
    const knowledgeBytes = Buffer.from(`Notes about zqxknowledge\n${'zqxknowledge text\n'.repeat(200)}`);
    const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
    db.prepare(
      `INSERT INTO email_compose_files(id,account_id,draft_id,revision,name,mime_type,size,sha256,storage_key,origin,
        selected,state,created_at) VALUES('0b0c0d0e-0000-4000-8000-000000000004',?,?,1,'Budget zqxcomposename.pdf',
        'application/pdf',?,?,?,'local',1,'ready',1765000000000)`,
    ).run(account, draft, composeBytes.length, sha(composeBytes), storageKey);
    db.prepare(
      `INSERT INTO knowledge_added_files(id,name,mime,bytes,digest,device,inode,state,added_at,updated_at)
       VALUES(?,'Notes zqxknowledgename.txt','text/plain',?,?,'1','2','ready',1765000000000,1765000000000)`,
    ).run(knowledgeId, knowledgeBytes.length, sha(knowledgeBytes));
    db.close();
    const accountFolder = createHash('sha256').update(account).digest('hex');
    const composeDir = join(dir, 'email-compose-files', accountFolder, draft, storageKey);
    mkdirSync(composeDir, { recursive: true });
    writeFileSync(join(composeDir, 'Budget zqxcomposename.pdf'), composeBytes);
    mkdirSync(join(dir, 'connector-state', 'knowledge-files'), { recursive: true });
    writeFileSync(join(dir, 'connector-state', 'knowledge-files', `${knowledgeId}.bin`), knowledgeBytes);

    await anonymizeProfile(dir, { key: KEY });
    const after = new Database(join(dir, 'brief.db'), { readonly: true });
    const compose = after
      .prepare('SELECT name, size, sha256 FROM email_compose_files WHERE storage_key=?')
      .get(storageKey) as { name: string; size: number; sha256: string };
    const knowledge = after
      .prepare('SELECT name, bytes, digest, device, inode FROM knowledge_added_files WHERE id=?')
      .get(knowledgeId) as { name: string; bytes: number; digest: string; device: string; inode: string };
    after.close();
    // The compose store finds a file at <sha256(account)>/<draft>/<storage key>/<name> (src/main/emailCompose/files.ts).
    expect(compose.name).not.toContain('zqx');
    const composeFile = readFileSync(join(dir, 'email-compose-files', accountFolder, draft, storageKey, compose.name));
    expect(compose.size).toBe(composeFile.length);
    expect(compose.sha256).toBe(sha(composeFile));
    expect(composeFile.includes(Buffer.from('zqx'))).toBe(false);
    // The knowledge worker finds a file at knowledge-files/<id>.bin (src/main/workers/knowledgeFileWorker.ts).
    const knowledgePath = join(dir, 'connector-state', 'knowledge-files', `${knowledgeId}.bin`);
    const knowledgeFile = readFileSync(knowledgePath);
    expect(knowledge.bytes).toBe(knowledgeFile.length);
    expect(knowledge.digest).toBe(sha(knowledgeFile));
    expect(knowledgeFile.includes(Buffer.from('zqx'))).toBe(false);
    const stat = statSync(knowledgePath);
    expect([knowledge.device, knowledge.inode]).toEqual([String(stat.dev), String(stat.ino)]);
  }, 60_000);

  it('keeps only the known settings of preferences.json and removes storage-maintenance.json', async () => {
    const dir = copyOfTemplate();
    writeFileSync(
      join(dir, 'preferences.json'),
      JSON.stringify({
        version: 25,
        permissions: { full_disk_access: 'granted', automation: 'unknown' },
        fda_check_pending: false,
        llm: {
          ask: {
            backend: 'anthropic',
            models: { anthropic: 'claude-sonnet-5', llmapi: null },
            systemPrompt: 'zqxprompt',
          },
          priorityMatching: true,
          shortlistModel: 'openai/gpt-5 zqxmodel',
        },
        people: { groupSuggestions: { enabled: true, instructions: 'Group zqxpeople', generation: 2 } },
        recentEmoji: [{ char: '👍' }, { custom: 'zqxemoji', accountId: 'acc-1' }],
        setup: { status: 'finished', checked: ['gmail'], importWindow: 90, updatedAt: 1765000000000 },
        workDomains: ['zqxwork.example.org'],
        unknownKey: { nested: 'zqxunknown' },
      }),
    );
    writeFileSync(join(dir, 'storage-maintenance.json'), JSON.stringify({ failedAt: 1, outcome: 'zqxoutcome' }));
    await anonymizeProfile(dir, { key: KEY });
    expect(existsSync(join(dir, 'storage-maintenance.json'))).toBe(false);
    const text = readFileSync(join(dir, 'preferences.json'), 'utf8');
    expect(text).not.toContain('zqx');
    expect(JSON.parse(text)).toEqual({
      version: 25,
      permissions: { full_disk_access: 'granted', automation: 'unknown' },
      fda_check_pending: false,
      llm: {
        ask: { backend: 'anthropic', models: { anthropic: 'claude-sonnet-5', llmapi: null } },
        priorityMatching: true,
      },
      people: { groupSuggestions: { enabled: true, generation: 2 } },
      recentEmoji: [{ char: '👍' }],
      setup: {
        status: 'finished',
        checked: ['gmail'],
        importWindow: 90,
        updatedAt: new Pseudonymizer(KEY).time.number(1765000000000),
      },
    });
  }, 60_000);

  it('keeps the Teams checkpoint joined to its conversation and removes the real conversation id', () => {
    const db = open(':memory:');
    db.pragma('foreign_keys = OFF');
    const conversation = '19:abc123def456@thread.v2';
    db.prepare(
      "INSERT INTO teams_conversations(account_id,conversation,kind,team_id,name,accessible) VALUES('a',?,'group',NULL,'Plan',1)",
    ).run(conversation);
    db.prepare("INSERT INTO teams_import_choices(account_id,conversation) VALUES('a',?)").run(conversation);
    const checkpoint = db.prepare("INSERT INTO teams_checkpoints(account_id,stream,cursor) VALUES('a',?,'{}')");
    for (const stream of [`history:${conversation}`, conversation, 'read-safety']) checkpoint.run(stream);
    anonymizeDatabase(db, { key: KEY });
    const streams = db.prepare('SELECT stream FROM teams_checkpoints ORDER BY stream').pluck().all() as string[];
    expect(streams.some((stream) => stream.includes('abc123def456'))).toBe(false);
    expect(streams).toContain('read-safety');
    const joined = db
      .prepare(
        `SELECT count(*) FROM teams_import_choices i JOIN teams_checkpoints k
         ON k.account_id=i.account_id AND k.stream=('history:' || i.conversation)`,
      )
      .pluck()
      .get();
    expect(joined).toBe(1);
    const bare = db
      .prepare('SELECT count(*) FROM teams_import_choices i JOIN teams_checkpoints k ON k.stream=i.conversation')
      .pluck()
      .get();
    expect(bare).toBe(1);
    db.close();
  });

  it('stops before any change when a column has no class', () => {
    const dir = copyOfTemplate();
    const db = new Database(join(dir, 'brief.db'));
    db.exec('ALTER TABLE gmail_messages ADD COLUMN leaked TEXT');
    const before = db.prepare('SELECT title FROM gmail_messages ORDER BY record_id').all();
    expect(() => anonymizeDatabase(db as unknown as Db, { key: KEY })).toThrow(ColumnClassRefusal);
    expect(() => anonymizeDatabase(db as unknown as Db, { key: KEY })).toThrow(/gmail_messages\.leaked/);
    expect(db.prepare('SELECT title FROM gmail_messages ORDER BY record_id').all()).toEqual(before);
    db.close();
  });
});
