/**
 * A generated source profile for the tests of add-personal-test-profiles group 5: a database made by the project's
 * migrations and filled through the source repositories (`seedRecord`), the Contact projection and the search index,
 * with an attachment file and the settings files. It is made in the temporary folder only. Addresses use example.com,
 * phone numbers 555-01xx, and the text is invented.
 *
 * `seedRecord` names a record `<source>:<key>`, and the fixture payloads use the key as the provider id. In the app a
 * record id is a random UUID (src/index/sourceIngestion.ts), so a provider id is never part of a Brief id. The
 * generator gives each record a provider id of its own and each account a key of its own, so that the leak check sees
 * the same separation as on a real profile.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { open, type Db } from '../../src/db/index';
import {
  CONTACT_TARGET,
  contactProjectionStatus,
  stepContactProjection,
} from '../../src/db/contacts/contactProjection';
import { projectionStatus } from '../../src/db/source/sourceProjection';
import { indexAll, seedRecord, withVec } from '../../src/db/rag/testing';
import type { SourcePayload } from '../../src/source/contract';
import { googleCalendarNativeKey } from '../../src/source/payloads/google-calendar';
import { whatsappNativeKey } from '../../src/source/payloads/whatsapp';

export const PERSON = (n: number): string => `person${n}@example.com`;
export const PHONE = (n: number): string => `+1202555${String(100 + (n % 100)).padStart(4, '0')}`;
/** A word that only the source holds: the leak tests search for it. */
export const SOURCE_WORD = 'Quillamorphic';
export const OWNER = 'owner@example.com';

function edit<T extends SourcePayload['source']>(
  _source: T,
  change: (payload: Extract<SourcePayload, { source: T }>) => void,
): (payload: SourcePayload) => void {
  return (payload) => change(payload as Extract<SourcePayload, { source: T }>);
}

/** A provider id for a record key: not part of the record id. */
const providerId = (prefix: string, key: string): string =>
  `${prefix}${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;

/** Mail threads, chats, notes, calendar series and cards with the uncommon shapes of design D4. */
export async function fillGeneratedSource(db: Db): Promise<void> {
  let time = 1_765_000_000_000;
  const html = `<div><table>${'<tr><td><b>Ledger</b></td><td><a href="https://www.example.org/plan">plan</a></td></tr>'.repeat(12)}</table></div>`;
  for (let t = 0; t < 12; t++) {
    const messages = t < 2 ? 11 : 2;
    for (let m = 0; m < messages; m++)
      seedRecord(db, 'gmail', `t${t}-m${m}`, {
        accountKey: OWNER,
        edit: edit('gmail', (p) => {
          p.messageId = providerId('msg', `t${t}-m${m}`);
          p.nativeKey = p.messageId;
          p.threadId = providerId('thr', `t${t}`);
          p.timestamp = time++;
          p.title = `Planning ${SOURCE_WORD} review ${t}`;
          p.body = `Hello, the ${SOURCE_WORD} meeting moves to Thursday. Regards, Person ${t}`;
          p.bodyFormat = 'text';
          p.participants = [
            { role: 'sender', kind: 'email', value: PERSON(t) },
            { role: 'to', kind: 'email', value: OWNER },
          ];
          if (t >= 2 && t < 4) {
            p.bodyFormat = 'html';
            p.body = html;
          }
          if (t >= 4 && t < 6)
            p.attachments = [
              {
                partKey: '2',
                attachmentId: providerId('att', `t${t}-m${m}`),
                filename: `${SOURCE_WORD} plan.pdf`,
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
  }
  for (let c = 0; c < 6; c++) {
    const group = c < 2;
    const members = (group ? [c, c + 10, c + 20] : [c]).map((n) => ({
      jid: `${PHONE(n).slice(1)}@s.whatsapp.net`,
      kind: 'phone' as const,
      value: PHONE(n),
      name: null,
    }));
    const chatKey = group ? `12036300000000000${c}@g.us` : members[0]!.jid;
    for (let m = 0; m < 3; m++)
      seedRecord(db, 'whatsapp', `chat${c}-m${m}`, {
        accountKey: PHONE(99),
        edit: edit('whatsapp', (p) => {
          p.chatKey = chatKey;
          p.messageId = providerId('WA', `chat${c}-m${m}`).toUpperCase();
          p.nativeKey = whatsappNativeKey(chatKey, p.messageId);
          p.timestamp = time++;
          p.chat = { kind: group ? 'group' : 'direct', name: `Chat ${c}`, members };
          p.participants = [{ role: 'sender', self: false, party: members[m % members.length]! }];
          if (c === 2) p.reactions = [{ emoji: '+1', sender: members[0]!, self: false, createdAt: time }];
        }),
      });
  }
  for (let n = 0; n < 6; n++)
    seedRecord(db, 'apple-notes', `note-${n}`, {
      accountKey: 'notes@example.com',
      edit: edit('apple-notes', (p) => {
        p.nativeKey = providerId('x-coredata-note-', `note-${n}`);
        p.timestamp = time++;
      }),
    });
  for (let s = 0; s < 4; s++)
    for (let e = 0; e < 2; e++)
      seedRecord(db, 'google-calendar', `event-${s}-${e}`, {
        accountKey: OWNER,
        edit: edit('google-calendar', (p) => {
          p.eventId = providerId('evt', `event-${s}-${e}`);
          p.nativeKey = googleCalendarNativeKey(p.calendarId, p.eventId);
          p.seriesId = providerId('ser', `series-${s}`);
          p.series = { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY;COUNT=2'], updatedAt: time };
          p.timestamp = time++;
        }),
      });
  for (let k = 0; k < 6; k++)
    seedRecord(db, 'google-contacts', `card${k}`, {
      accountKey: OWNER,
      edit: edit('google-contacts', (p) => {
        p.nativeKey = `people/${providerId('c', `card${k}`)}`;
        p.displayName = `Card Person ${k}`;
        p.identifiers = [{ label: null, value: PERSON(k), kind: 'email', normalizedValue: PERSON(k) }];
      }),
    });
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

/**
 * The file index of the downloaded attachment (migration 129): its page text, OCR and description, and an Ask chat
 * whose answer cites the page. Each text holds SOURCE_WORD, so the leak tests see these tables too.
 */
function fillFileIndex(db: Db, attachmentId: string): void {
  const file = db
    .prepare(
      `SELECT a.record_id, m.account_id, d.digest, r.revision FROM gmail_attachments a
        JOIN gmail_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=a.record_id
        JOIN gmail_attachment_downloads d ON d.attachment_id=a.id WHERE a.id=?`,
    )
    .get(attachmentId) as { record_id: string; account_id: string; digest: string; revision: number };
  const fileId = `file:gmail:${attachmentId}`;
  const revision = `${file.revision}:${file.digest}`;
  const text = `The ${SOURCE_WORD} ledger plan, page one.`;
  db.prepare(
    `INSERT INTO file_index_files(id,revision,source,account_id,record_id,attachment_id,record_revision,generation,digest,
      title,mime,stamp,page_count,next_page,state,updated) VALUES(?,?,'gmail',?,?,?,?,1,?,?,'application/pdf',1,1,2,'done',1)`,
  ).run(
    fileId,
    revision,
    file.account_id,
    file.record_id,
    attachmentId,
    file.revision,
    file.digest,
    `${SOURCE_WORD} plan.pdf`,
  );
  const page = db
    .prepare(
      `INSERT INTO file_index_pages(file_id,page,native,ocr,description,model,status,indexed_at)
        VALUES(?,1,?,?,?,'local','ready',1)`,
    )
    .run(fileId, text, text, `A page about the ${SOURCE_WORD} plan.`).lastInsertRowid;
  // The insert trigger of the chunk table fills the full-text index file_index_fts.
  db.prepare("INSERT INTO file_index_chunks(page_id,field,text) VALUES(?,'nativeText',?)").run(page, text);
  db.prepare("INSERT INTO file_index_config VALUES(1,?,'{}','vision-1')").run(
    JSON.stringify({ excluded: [], paused: false, vendor: null, model: '', allowance: 1000 }),
  );
  db.prepare("INSERT INTO file_index_usage VALUES('2026-12',3)").run();
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('chat-files',?,1,1)").run(
    `${SOURCE_WORD} plan question`,
  );
  db.prepare(
    `INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at)
      VALUES('chat-files-answer','chat-files',0,'assistant',?,'complete',1,1)`,
  ).run(`The ${SOURCE_WORD} plan is on page one.`);
  db.prepare(
    `INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,started_at)
      VALUES('call-files','chat-files','chat-files-answer',0,'search_files','{}','ok',1)`,
  ).run();
  db.prepare(
    `INSERT INTO ask_file_evidence(id,tool_call_id,file_id,revision,page,record_id,account_id,source,title,snippet,
      native_text,ocr,description,model,status,sent_at,sent_text)
      VALUES('evidence-files','call-files',?,?,1,?,?,'gmail',?,?,?,?,?,'local','ready',1,?)`,
  ).run(
    fileId,
    revision,
    file.record_id,
    file.account_id,
    `${SOURCE_WORD} plan.pdf`,
    text,
    text,
    text,
    `A page about the ${SOURCE_WORD} plan.`,
    JSON.stringify({ title: `${SOURCE_WORD} plan.pdf`, nativeText: text }),
  );
}

/** Makes a generated source profile in `dir`: the database, one downloaded attachment, and the settings files. */
export async function makeGeneratedProfile(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const db = open(join(dir, 'brief.db'));
  await fillGeneratedSource(db);
  const attachment = db
    .prepare(
      'SELECT a.id, m.account_id FROM gmail_attachments a JOIN gmail_messages m ON m.record_id=a.record_id LIMIT 1',
    )
    .get() as { id: string; account_id: string };
  const relativePath = `${attachment.account_id}/${SOURCE_WORD} plan.pdf`;
  const bytes = Buffer.from(`%PDF-1.4\n% ${SOURCE_WORD} ${'Ledger plan text '.repeat(120)}\n%%EOF\n`);
  db.prepare(
    `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,state,phase,relative_path,
      byte_count,digest,attempts,updated_at,requested_at) VALUES(?,?,(SELECT fingerprint FROM gmail_attachments WHERE id=?),
      1,'downloaded','ready',?,?,?,0,1,1)
      ON CONFLICT(attachment_id) DO UPDATE SET state='downloaded',phase='ready',relative_path=excluded.relative_path,
        byte_count=excluded.byte_count,digest=excluded.digest,temp_path=NULL`,
  ).run(
    attachment.id,
    attachment.account_id,
    attachment.id,
    relativePath,
    bytes.length,
    createHash('sha256').update(bytes).digest('hex'),
  );
  fillFileIndex(db, attachment.id);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  mkdirSync(join(dir, 'source-files', 'gmail', attachment.account_id), { recursive: true });
  writeFileSync(join(dir, 'source-files', 'gmail', relativePath), bytes);
  writeFileSync(
    join(dir, 'preferences.json'),
    JSON.stringify({ version: 25, permissions: { full_disk_access: 'granted', automation: 'unknown' } }),
  );
  writeFileSync(join(dir, 'storage-maintenance.json'), JSON.stringify({ failedAt: 1, outcome: 'timeout' }));
  mkdirSync(join(dir, 'browser-profile'), { recursive: true });
  writeFileSync(join(dir, 'browser-profile', 'Cookies'), 'sign-in state');
}
