/**
 * The ONE WhatsApp fixture (add-whatsapp-source, BRIEF_WHATSAPP_FIXTURE=1):
 * a fake wacli that answers seven acquisition shapes and three bounded Brief
 * operations against a real wacli.db built from the pinned schema
 * (seeds/wacli-fixture/schema.sql).
 * The spawned stub (seeds/wacli-fixture/wacli-stub.mjs) and the in-process
 * fake (test-fixtures.ts) both call runWacliFixture, so they cannot drift.
 *
 * Store state lives in the store directory, like the real helper's:
 *   wacli.db            the mirror Brief reads
 *   session.db          a placeholder (Brief must never open it)
 *   .fixture-state.json {number, linked, syncs, history, briefSends,
 *                        briefUploads, briefCreates, briefChecks}
 *   .fixture-logout     gate: the next call (pairing aside) loses the link
 *                        and reports `logged_out`; the file is then removed
 *   .fixture-revoke     gate holding one fixture message ID: the next
 *                        successful sync revokes (tombstones) that message
 *   .fixture-release-upload / .fixture-release-ack  release a send held by
 *                        WACLI_STUB_WAIT_UPLOAD=1 / WACLI_STUB_WAIT_ACK=1
 *                        (10 s, then the operation fails)
 * WACLI_STUB_BARRIER interrupts one Brief operation at before-dispatch,
 * after-dispatch or after-ack for crash/replay tests. WACLI_STUB_REACT
 * (refuse, lost, lost-after-ack, unstored) shapes a reaction: see reactFixture.
 *
 * Corpus (times relative to `now`, the anchor; seconds in wacli.db):
 *   - Ana (direct; the iMessage fixture's Anna, +14155551234): a question, the user's reply, a captioned photo, a voice
 *     note, an over-limit video, an expired photo, Ana's 👍 on the reply, a
 *     message from 400 days ago (outside a 12-month window), a message
 *     tombstoned before import, a row with no payload
 *   - Ben (direct, profile name only), Carla (unresolved LID)
 *   - a new recipient, +14155550142: `brief recipient-check` verifies the
 *     number, but no chat or message holds it (FIXTURE_NEW_RECIPIENT)
 *   - Family (group chat with Ana, Ben and Carla): two messages, a quoted
 *     reply, a poll and a location (neither imported)
 *   - Book club (group chat): 1,200 messages, more than two pages; the oldest
 *     carries a photo older than 3 months (downloaded only on demand)
 *   - a Channel message and a status broadcast (never imported)
 *   First sync after linking: Ana writes again, edits nothing; the user's
 *   reply is edited; Ana removes her 👍; Ana deletes her Family message for
 *   everyone. Later syncs add nothing.
 *   Older history: Ana answers with three older messages then "start of
 *   history"; Family never answers (unanswered).
 *   Media: like WhatsApp's servers, a direct download of media older than 30
 *   days answers 403 (and 410 once marked unavailable); `media retry` has the
 *   phone re-upload it into `<store>/media/`, as wacli v0.19.0 does.
 *
 * Scenarios (WACLI_STUB_SCENARIO): default, pair-timeout, passkey, logged-out
 * (the first sync after linking drops the link), schema-drift, stall,
 * malformed, locked, offline, mismatch (the scan links the work number, so a
 * relink of the personal account is a different account), phone-gone (the
 * phone no longer holds retried media), phone-silent (it never answers),
 * partial-membership (a verifiable declined member, 99900000001, whose group
 * participation fails with 403), self-lid-check (a saved self chat; after the
 * first check `auth status` reports a linked LID and self sends echo LIDs),
 * chat-navigation (Ana muted for two days, Family muted indefinitely), media
 * (the direct chat "UAT media" with the messages that
 * src/connectors/testing/media/acquisition.json declares: `media download` and
 * the phone's `media retry` write each declared corpus file's exact bytes;
 * complete-uat-ws07 D2), source-formatting (one formatted message from Ben,
 * FIXTURE_FORMATTED; preserve-source-formatting 6.1).
 * WACLI_STUB_ACCOUNT=work links the second number. WACLI_STUB_NOW anchors the
 * corpus (default today 00:00 UTC). WACLI_STUB_QR_MS spaces pairing codes;
 * WACLI_STUB_BOOTSTRAP_MS keeps the post-scan history sync running that long.
 * WACLI_STUB_MEDIA_HANG=1 hangs media downloads. WACLI_STUB_LOG appends each
 * call's argv to that file.
 */
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_SQL = resolve(HERE, '../../../seeds/wacli-fixture/schema.sql');
export const FIXTURE_NUMBERS = { personal: '14155552699', work: '14155552698' };
/** Registered on WhatsApp but held in no chat: a verified new recipient (complete-uat-ws08 W01-f). */
export const FIXTURE_NEW_RECIPIENT = '14155550142';
export const FIXTURE_JIDS = {
  ana: '14155551234@s.whatsapp.net',
  ben: '14155552672@s.whatsapp.net',
  carla: '99887766@lid',
  family: '120363000000000001@g.us',
  bookClub: '120363000000000002@g.us',
  channel: '120363999000000000@newsletter',
};
export const MIB = 1024 * 1024;
const DAY = 86_400;
export const MEDIA_CHAT_JID = '14155550142@s.whatsapp.net';
export const MEDIA_CORPUS_ROOT = resolve(HERE, '../testing/media');
/**
 * `source-formatting` (preserve-source-formatting 6.1, dev-only): Ben's chat
 * holds this text a day before the anchor. It has a bold line and a
 * two-item list, as WhatsApp writes them.
 */
export const FIXTURE_FORMATTED = '*Saturday plan*\n- Bring snacks\n- Bring cash';

let declaredMedia;
/** acquisition.json's `whatsapp` entry, read once. */
function mediaDeclaration() {
  declaredMedia ??= JSON.parse(readFileSync(join(MEDIA_CORPUS_ROOT, 'acquisition.json'), 'utf8')).whatsapp;
  return declaredMedia;
}
/** The media scenario's rows, in declaration order: `days` before the anchor, a minute apart. */
function mediaMessages(nowMs) {
  const t = Math.floor(nowMs / 1000);
  return mediaDeclaration().messages.map((m, i) => ({
    chat: MEDIA_CHAT_JID,
    id: m.id,
    ts: t - m.days * DAY - 3600 + i * 60,
    sender: MEDIA_CHAT_JID,
    text: '',
    mediaType: m.type,
    caption: '',
    filename: m.filename,
    mime: m.mime,
    fileLength: m.outcome === 'over-limit' ? 150 * MIB : readFileSync(join(MEDIA_CORPUS_ROOT, m.file)).length,
    directPath: `/v/t62/${m.id.toLowerCase()}`,
    mediaKey: true,
  }));
}
/** The declared corpus bytes for one media-scenario message, or undefined for every other message. */
function declaredMediaBytes(chat, id) {
  if (chat !== MEDIA_CHAT_JID) return undefined;
  const entry = mediaDeclaration().messages.find((m) => m.id === id);
  return entry?.file ? readFileSync(join(MEDIA_CORPUS_ROOT, entry.file)) : undefined;
}

/** Default anchor: today 00:00 UTC, stable across spawns of one day. */
export function fixtureNow(env = process.env) {
  return env.WACLI_STUB_NOW ? Number(env.WACLI_STUB_NOW) : Math.floor(Date.now() / 86_400_000) * 86_400_000;
}

function statePath(store) {
  return join(store, '.fixture-state.json');
}
function readState(store) {
  try {
    return JSON.parse(readFileSync(statePath(store), 'utf8'));
  } catch {
    return { number: null, linked: false, syncs: 0, history: {} };
  }
}
function writeState(store, state) {
  writeFileSync(statePath(store), JSON.stringify(state));
}

async function briefInput(stream) {
  if (!stream) throw new Error('missing brief stdin');
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > 1024 * 1024) throw new Error('brief request too large');
    chunks.push(chunk);
  }
  const source = Buffer.concat(chunks).toString('utf8');
  const request = JSON.parse(source, (key, value, context) => {
    if ((key === 'expectedDevice' || key === 'expectedInode') && typeof value === 'number') {
      if (!context?.source || !/^(0|[1-9][0-9]*)$/.test(context.source)) throw new Error('invalid file identity');
      return BigInt(context.source);
    }
    return value;
  });
  if (!request || Array.isArray(request) || typeof request !== 'object') throw new Error('invalid brief request');
  return request;
}

function briefDigest(request) {
  const payload = {
    protocolVersion: request.protocolVersion,
    operationId: request.operationId,
    accountJid: request.accountJid,
    storeBinding: request.storeBinding,
    kind: request.kind,
    ...(request.targetJid ? { targetJid: request.targetJid } : {}),
    ...(request.text ? { text: request.text } : {}),
    ...(request.mentions?.length ? { mentions: request.mentions } : {}),
    ...(request.quote
      ? {
          quote: {
            messageId: request.quote.messageId,
            senderJid: request.quote.senderJid,
            chatJid: request.quote.chatJid,
          },
        }
      : {}),
    ...(request.file
      ? {
          file: {
            path: request.file.path,
            sha256: request.file.sha256,
            size: request.file.size,
            name: request.file.name,
            mime: request.file.mime,
            presentation: request.file.presentation,
            ...(request.file.expectedDevice !== undefined ? { expectedDevice: request.file.expectedDevice } : {}),
            ...(request.file.expectedInode !== undefined ? { expectedInode: request.file.expectedInode } : {}),
          },
        }
      : {}),
    ...(request.group ? { group: { name: request.group.name, members: request.group.members } } : {}),
    ...(request.reaction
      ? {
          reaction: {
            messageId: request.reaction.messageId,
            senderJid: request.reaction.senderJid ?? null,
            emoji: request.reaction.emoji,
          },
        }
      : {}),
  };
  const canonical = JSON.stringify(payload, (_key, value) =>
    typeof value === 'bigint' ? JSON.rawJSON(value.toString()) : value,
  ).replace(/[<>&\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return createHash('sha256').update(canonical).digest('hex');
}

function briefUploadOwnerPath(store, operationId) {
  return join(store, `.brief-upload-${createHash('sha256').update(operationId).digest('hex')}.owner`);
}

function briefUploadOwnerLive(store, operationId) {
  try {
    const pid = Number(readFileSync(briefUploadOwnerPath(store, operationId), 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) return true;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ESRCH') return false;
    return true;
  }
}

function briefResult(row) {
  const state = row.state === 'started' ? 'uncertain' : row.state;
  return {
    operationId: row.operation_id,
    state,
    requestDigest: row.request_digest,
    ...(row.native_id ? { nativeId: row.native_id } : {}),
    ...(row.envelope ? { envelope: JSON.parse(row.envelope) } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
  };
}

function settledBriefResult(db, store, row) {
  if (row.state !== 'uploading' || briefUploadOwnerLive(store, row.operation_id)) return briefResult(row);
  // A finished writer may have advanced the row after the first read.
  const fresh = db.prepare('SELECT * FROM brief_operations WHERE operation_id=?').get(row.operation_id);
  if (fresh.state !== 'uploading' || briefUploadOwnerLive(store, row.operation_id)) return briefResult(fresh);
  return { ...briefResult(fresh), state: 'failed-before-dispatch', reason: 'upload-interrupted' };
}

/**
 * `brief execute` kind `reaction` (add-emoji-reactions-and-picker D4), as the fork brief-v0.19.0.6 runs it: the chat,
 * the message and, in a group, its held sender; an empty emoji removes. The target must be held live in the chat and
 * not be a reaction row, else `failed-before-dispatch` with `target-unavailable` (the authorization is consumed).
 * After the acknowledgement the user's own reaction row is written with the linked JID and the server time, and the
 * envelope names the target and the emoji. `.fixture-state.json` counts `briefReactions` (dispatches).
 *
 * WACLI_STUB_REACT: `refuse` (refused before dispatch, `target-unavailable`), `lost` (dispatched, the ledger stays
 * `started`, no own row, no answer: Brief sees a lost response and `operation-status` says `uncertain`),
 * `lost-after-ack` (acknowledged in the ledger with the own row, no answer: `operation-status` settles it),
 * `unstored` (acknowledged with `stored: false` and no own row).
 */
function reactFixture(db, store, env, req, digest, number, write, fail) {
  const r = req.reaction;
  const group = typeof req.targetJid === 'string' && req.targetJid.endsWith('@g.us');
  if (
    !req.targetJid ||
    !r ||
    typeof r.messageId !== 'string' ||
    !r.messageId ||
    typeof r.emoji !== 'string' ||
    req.text ||
    req.mentions?.length ||
    req.quote ||
    req.file ||
    req.group ||
    (group ? typeof r.senderJid !== 'string' || !r.senderJid : r.senderJid !== null)
  )
    return fail();
  const me = `${number}@s.whatsapp.net`;
  const record = (state, extra = {}) =>
    db
      .prepare(
        `INSERT INTO brief_operations(operation_id,authorization_id,account_jid,store_binding,request_digest,kind,state,native_id,envelope,reason)
         VALUES(?,?,?,?,?,'reaction',?,?,?,?)`,
      )
      .run(
        req.operationId,
        req.authorizationId,
        req.accountJid,
        req.storeBinding,
        digest,
        state,
        extra.nativeId ?? '',
        extra.envelope ? JSON.stringify(extra.envelope) : null,
        extra.reason ?? null,
      );
  const result = () =>
    write(briefResult(db.prepare('SELECT * FROM brief_operations WHERE operation_id=?').get(req.operationId)));
  db.prepare('INSERT OR IGNORE INTO brief_store_binding(singleton,account_jid,store_binding) VALUES(1,?,?)').run(
    req.accountJid,
    req.storeBinding,
  );
  const target = db
    .prepare(
      `SELECT sender_jid,from_me,revoked,deleted_at,payload_purged_at,reaction_to_id FROM messages WHERE chat_jid=? AND msg_id=?`,
    )
    .get(req.targetJid, r.messageId);
  const bare = (jid) => (jid ?? '').replace(/:[0-9]+@/, '@');
  const held =
    !!target &&
    !target.revoked &&
    target.deleted_at === null &&
    target.payload_purged_at === null &&
    !target.reaction_to_id &&
    (!group || (target.from_me ? r.senderJid === me : bare(target.sender_jid) === r.senderJid));
  if (!held || env.WACLI_STUB_REACT === 'refuse') {
    record('failed-before-dispatch', { reason: 'target-unavailable' });
    return result();
  }
  const nativeId = `fixture-${req.operationId}`;
  record('started', { nativeId });
  writeState(store, { ...readState(store), briefReactions: (readState(store).briefReactions ?? 0) + 1 });
  if (env.WACLI_STUB_REACT === 'lost') return fail();
  const now = new Date();
  const stored = env.WACLI_STUB_REACT !== 'unstored';
  const envelope = {
    accountJid: req.accountJid,
    chatJid: req.targetJid,
    file: null,
    kind: 'reaction',
    nativeId,
    reaction: { emoji: r.emoji, senderJid: r.senderJid, targetMessageId: r.messageId },
    senderJid: me,
    serverTimestamp: now.toISOString(),
    stored,
    wireMessage: {
      reactionMessage: {
        key: {
          remoteJid: req.targetJid,
          fromMe: !!target.from_me,
          id: r.messageId,
          ...(group ? { participant: r.senderJid } : {}),
        },
        text: r.emoji,
        senderTimestampMS: String(now.getTime()),
      },
    },
  };
  db.transaction(() => {
    db.prepare("UPDATE brief_operations SET state='acknowledged',envelope=? WHERE operation_id=?").run(
      JSON.stringify(envelope),
      req.operationId,
    );
    if (stored)
      insertMessage(db, {
        chat: req.targetJid,
        id: nativeId,
        ts: Math.floor(now.getTime() / 1000),
        fromMe: true,
        sender: me,
        reactionTo: r.messageId,
        emoji: r.emoji,
      });
  })();
  if (env.WACLI_STUB_REACT === 'lost-after-ack') return fail();
  return result();
}

/** Bounded fake of the dedicated Brief helper protocol, persisted in wacli.db. */
async function runBriefFixture(command, store, env, io, Database, state, number) {
  const write = (value) => {
    io.stdout.write(JSON.stringify(value) + '\n');
    return 0;
  };
  const fail = () => {
    io.stderr.write('brief-operation-failed\n');
    return 1;
  };
  let req;
  try {
    req = await briefInput(io.stdin);
  } catch {
    return fail();
  }
  if (
    req.protocolVersion !== 1 ||
    !req.accountJid ||
    !req.storeBinding ||
    req.accountJid !== `${number}@s.whatsapp.net`
  )
    return fail();
  if (command === 'brief recipient-check') {
    if (!state.linked || !/^[1-9][0-9]{5,14}$/.test(req.phone ?? '')) return fail();
    const verified =
      [FIXTURE_JIDS.ana, FIXTURE_JIDS.ben].some((jid) => jid.startsWith(`${req.phone}@`)) ||
      req.phone === FIXTURE_NEW_RECIPIENT ||
      (env.WACLI_STUB_SCENARIO === 'partial-membership' && req.phone === '99900000001');
    writeState(store, { ...state, briefChecks: (state.briefChecks ?? 0) + 1 });
    return write({
      protocolVersion: 1,
      accountJid: req.accountJid,
      storeBinding: req.storeBinding,
      phone: req.phone,
      verified,
      ...(verified ? { targetJid: `${req.phone}@s.whatsapp.net`, phoneJid: `${req.phone}@s.whatsapp.net` } : {}),
    });
  }
  if (command === 'brief erase-message') return eraseFixtureMessage(store, req, io, Database, state, write, fail);
  if (!existsSync(join(store, 'wacli.db'))) return fail();
  const db = new Database(join(store, 'wacli.db'), {
    readonly: command === 'brief operation-status',
    fileMustExist: true,
  });
  let ownedUploadPath;
  try {
    const binding = db.prepare('SELECT account_jid,store_binding FROM brief_store_binding WHERE singleton=1').get();
    const bound = binding && binding.account_jid === req.accountJid && binding.store_binding === req.storeBinding;
    if (command === 'brief operation-status') {
      if (!bound || !req.operationId) return fail();
      const row = db.prepare('SELECT * FROM brief_operations WHERE operation_id=?').get(req.operationId);
      if (row && env.WACLI_STUB_SCENARIO === 'self-lid-check')
        writeState(store, { ...readState(store), briefChecks: (readState(store).briefChecks ?? 0) + 1 });
      return row ? write(settledBriefResult(db, store, row)) : fail();
    }
    if (
      command !== 'brief execute' ||
      !state.linked ||
      !req.operationId ||
      !req.authorizationId ||
      !['text', 'file', 'create-group', 'reaction'].includes(req.kind)
    )
      return fail();
    if (binding && !bound) return fail();
    const digest = briefDigest(req);
    if (req.requestDigest !== digest) return fail();
    const existing = db.prepare('SELECT * FROM brief_operations WHERE operation_id=?').get(req.operationId);
    if (existing) {
      if (
        existing.authorization_id !== req.authorizationId ||
        existing.account_jid !== req.accountJid ||
        existing.store_binding !== req.storeBinding ||
        existing.request_digest !== digest
      )
        return fail();
      return write(settledBriefResult(db, store, existing));
    }
    if (db.prepare('SELECT 1 FROM brief_operations WHERE authorization_id=?').get(req.authorizationId)) return fail();
    if (req.kind === 'reaction') return reactFixture(db, store, env, req, digest, number, write, fail);
    if (req.reaction) return fail();
    if (req.kind === 'text' && (!req.targetJid || !req.text || req.file || req.group)) return fail();
    if (req.kind === 'file' && (!req.targetJid || !req.file || req.text || req.group)) return fail();
    if (
      req.kind === 'file' &&
      (typeof req.file.expectedDevice !== 'bigint' ||
        req.file.expectedDevice < 0n ||
        req.file.expectedDevice > (1n << 64n) - 1n ||
        typeof req.file.expectedInode !== 'bigint' ||
        req.file.expectedInode <= 0n ||
        req.file.expectedInode > (1n << 64n) - 1n)
    )
      return fail();
    if (
      req.kind === 'create-group' &&
      (!req.group?.name || !req.group.members?.length || req.targetJid || req.text || req.file)
    )
      return fail();
    const nativeId = req.kind === 'create-group' ? '' : `fixture-${req.operationId}`;
    const initialState = req.kind === 'file' ? 'uploading' : 'started';
    if (req.kind === 'file') {
      const path = briefUploadOwnerPath(store, req.operationId);
      try {
        writeFileSync(path, String(process.pid), { flag: 'wx' });
      } catch {
        if (briefUploadOwnerLive(store, req.operationId)) return fail();
        rmSync(path, { force: true });
        writeFileSync(path, String(process.pid), { flag: 'wx' });
      }
      ownedUploadPath = path;
    }
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO brief_store_binding(singleton,account_jid,store_binding) VALUES(1,?,?)').run(
        req.accountJid,
        req.storeBinding,
      );
      db.prepare(
        'INSERT INTO brief_operations(operation_id,authorization_id,account_jid,store_binding,request_digest,kind,state,native_id) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        req.operationId,
        req.authorizationId,
        req.accountJid,
        req.storeBinding,
        digest,
        req.kind,
        initialState,
        nativeId,
      );
    })();
    if (req.kind === 'file') {
      let fd;
      try {
        fd = openSync(req.file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
        const stat = fstatSync(fd, { bigint: true });
        if (
          !stat.isFile() ||
          stat.size !== BigInt(req.file.size) ||
          stat.size > BigInt(100 * MIB) ||
          stat.dev !== req.file.expectedDevice ||
          stat.ino !== req.file.expectedInode
        )
          return fail();
        const bytes = readFileSync(fd);
        if (createHash('sha256').update(bytes).digest('hex') !== req.file.sha256) return fail();
      } catch {
        return fail();
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
      writeState(store, { ...readState(store), briefUploads: (readState(store).briefUploads ?? 0) + 1 });
      if (env.WACLI_STUB_WAIT_UPLOAD === '1') {
        const gate = join(store, '.fixture-release-upload');
        const deadline = Date.now() + 10_000;
        while (!existsSync(gate) && Date.now() < deadline) await sleep(20);
        if (!existsSync(gate)) return fail();
      }
      if (env.WACLI_STUB_BARRIER === 'before-dispatch') return fail();
      db.prepare("UPDATE brief_operations SET state='started',upload_fact=? WHERE operation_id=?").run(
        JSON.stringify({ path: '/fixture/upload', sha256: req.file.sha256 }),
        req.operationId,
      );
    }
    const counter = req.kind === 'create-group' ? 'briefCreates' : 'briefSends';
    writeState(store, { ...readState(store), [counter]: (readState(store)[counter] ?? 0) + 1 });
    if (env.WACLI_STUB_SCENARIO === 'self-lid-check' && req.kind === 'text')
      writeState(store, { ...readState(store), briefTexts: (readState(store).briefTexts ?? 0) + 1 });
    if (env.WACLI_STUB_BARRIER === 'after-dispatch') return fail();
    const finalId =
      req.kind === 'create-group'
        ? `120${BigInt(`0x${createHash('sha256').update(req.operationId).digest('hex').slice(0, 16)}`).toString()}@g.us`
        : nativeId;
    const mediaKind =
      req.kind === 'file'
        ? ['image', 'video', 'audio'].includes(req.file.presentation)
          ? req.file.presentation
          : 'document'
        : null;
    const mediaMessage =
      req.kind === 'file'
        ? {
            url: '/fixture/upload',
            directPath: '/fixture/upload',
            mediaKey: 'AQID',
            fileEncSha256: 'AQID',
            fileSha256: 'AQID',
            fileLength: String(req.file.size),
            mimetype: req.file.mime,
            ...(mediaKind === 'document' ? { fileName: req.file.name, title: req.file.name } : {}),
            ...(req.quote
              ? {
                  contextInfo: {
                    stanzaId: req.quote.messageId,
                    participant: req.quote.senderJid,
                    remoteJid: req.quote.chatJid,
                  },
                }
              : {}),
          }
        : null;
    const envelope =
      req.kind === 'create-group'
        ? {
            kind: mediaKind ?? req.kind,
            accountJid: req.accountJid,
            jid: finalId,
            name: req.group.name,
            createdAt: new Date().toISOString(),
            participants: req.group.members.map((jid) => ({ jid, error: jid.startsWith('999') ? 403 : 0 })),
          }
        : {
            kind: mediaKind ?? req.kind,
            accountJid: req.accountJid,
            nativeId: finalId,
            chatJid:
              env.WACLI_STUB_SCENARIO === 'self-lid-check' && req.targetJid === req.accountJid
                ? '123456789012345@lid'
                : req.targetJid,
            senderJid:
              env.WACLI_STUB_SCENARIO === 'self-lid-check' && req.targetJid === req.accountJid
                ? '123456789012345:1@lid'
                : req.accountJid,
            serverTimestamp: new Date().toISOString(),
            wireMessage:
              req.kind === 'text'
                ? req.quote || req.mentions?.length
                  ? {
                      extendedTextMessage: {
                        text: req.text,
                        contextInfo: {
                          ...(req.quote
                            ? {
                                stanzaId: req.quote.messageId,
                                participant: req.quote.senderJid,
                                remoteJid: req.quote.chatJid,
                              }
                            : {}),
                          ...(req.mentions?.length ? { mentionedJid: req.mentions } : {}),
                        },
                      },
                    }
                  : { conversation: req.text }
                : { [`${mediaKind}Message`]: mediaMessage },
            file:
              req.kind === 'file'
                ? { name: req.file.name, mime: req.file.mime, sha256: req.file.sha256, size: req.file.size }
                : null,
          };
    db.prepare("UPDATE brief_operations SET state='acknowledged',native_id=?,envelope=? WHERE operation_id=?").run(
      finalId,
      JSON.stringify(envelope),
      req.operationId,
    );
    if (env.WACLI_STUB_WAIT_ACK === '1') {
      const gate = join(store, '.fixture-release-ack');
      const deadline = Date.now() + 10_000;
      while (!existsSync(gate) && Date.now() < deadline) await sleep(20);
      if (!existsSync(gate)) return fail();
    }
    if (env.WACLI_STUB_BARRIER === 'after-ack') return fail();
    return write(briefResult(db.prepare('SELECT * FROM brief_operations WHERE operation_id=?').get(req.operationId)));
  } catch {
    return fail();
  } finally {
    if (ownedUploadPath) rmSync(ownedUploadPath, { force: true });
    db.close();
  }
}

/** The messages of the store as first linked, in insert (row) order. */
export function initialMessages(nowMs, number) {
  const t = Math.floor(nowMs / 1000);
  const me = `${number}@s.whatsapp.net`;
  const { ana, ben, carla, family, bookClub, channel } = FIXTURE_JIDS;
  const m = [
    { chat: ana, id: 'ana-old', ts: t - 400 * DAY, sender: ana, text: 'From last year' },
    { chat: ana, id: 'ana-1', ts: t - 2 * DAY, sender: ana, text: 'Are we still on for dinner?' },
    { chat: ana, id: 'ana-2', ts: t - 2 * DAY + 60, fromMe: true, sender: me, text: 'Yes, 8pm' },
    {
      chat: ana,
      id: 'ana-photo',
      ts: t - 2 * DAY + 120,
      sender: ana,
      text: 'the place',
      mediaType: 'image',
      caption: 'the place',
      mime: 'image/jpeg',
      fileLength: 2048,
      directPath: '/v/t62/ana-photo',
      mediaKey: true,
    },
    {
      chat: ana,
      id: 'ana-voice',
      ts: t - 2 * DAY + 180,
      sender: ana,
      text: '[Audio]',
      mediaType: 'audio',
      caption: '',
      mime: 'audio/ogg; codecs=opus',
      fileLength: 4096,
      directPath: '/v/t62/ana-voice',
      mediaKey: true,
    },
    {
      chat: ana,
      id: 'ana-video',
      ts: t - 2 * DAY + 240,
      fromMe: true,
      sender: me,
      text: '',
      mediaType: 'video',
      caption: '',
      mime: 'video/mp4',
      fileLength: 150 * MIB,
      directPath: '/v/t62/ana-video',
      mediaKey: true,
    },
    {
      chat: ana,
      id: 'ana-expired',
      ts: t - 30 * DAY,
      sender: ana,
      text: '',
      mediaType: 'image',
      caption: '',
      mime: 'image/jpeg',
      fileLength: 1024,
      directPath: '/v/t62/ana-expired',
      mediaKey: true,
      unavailableAt: t - DAY,
    },
    { chat: ana, id: 'ana-react-1', ts: t - 2 * DAY + 300, sender: ana, reactionTo: 'ana-2', emoji: '👍' },
    {
      chat: ana,
      id: 'ana-gone',
      ts: t - 3 * DAY,
      sender: ana,
      text: '',
      revoked: true,
      deletedAt: t - 3 * DAY + 5,
      deletionReason: 'whatsapp-revoke',
    },
    { chat: ana, id: 'ana-blank', ts: t - 3 * DAY + 10, sender: ana, text: '' },
    { chat: ben, id: 'ben-1', ts: t - DAY, sender: ben, text: 'Can you send me the slides?' },
    { chat: carla, id: 'carla-1', ts: t - DAY + 30, sender: carla, text: 'Hi, this is Carla from the school' },
    { chat: family, id: 'fam-1', ts: t - DAY + 60, sender: ana, text: 'Family lunch on Sunday?' },
    { chat: family, id: 'fam-2', ts: t - DAY + 120, sender: ben, text: "I'm in", quoted: 'fam-1' },
    { chat: family, id: 'fam-poll', ts: t - DAY + 180, sender: ana, text: 'Poll: Where?', poll: true },
    { chat: family, id: 'fam-loc', ts: t - DAY + 240, sender: ben, text: '', mediaType: 'location', caption: 'Park' },
    { chat: channel, id: 'news-1', ts: t - DAY + 300, text: 'Channel news' },
  ];
  for (let i = 0; i < 1200; i++)
    m.push({
      chat: bookClub,
      id: `book-${String(i).padStart(4, '0')}`,
      ts: t - 200 * DAY + i * 3600,
      sender: i % 2 ? ana : ben,
      text: `Chapter ${i} thoughts`,
    });
  // Older than 3 months: its photo downloads only when the message is opened.
  Object.assign(m[m.length - 1200], {
    mediaType: 'image',
    caption: 'Chapter 0 thoughts',
    mime: 'image/jpeg',
    fileLength: 2048,
    directPath: '/v/t62/book-photo',
    mediaKey: true,
  });
  return m;
}
/** What each sync after linking adds (index 0 = the first sync). */
function syncDelta(index, nowMs) {
  const t = Math.floor(nowMs / 1000);
  const { ana } = FIXTURE_JIDS;
  if (index !== 0) return [];
  return [
    { op: 'insert', row: { chat: ana, id: 'ana-3', ts: t - 3600, sender: ana, text: 'Running 10 min late' } },
    { op: 'edit', chat: ana, id: 'ana-2', text: 'Yes, 8:30pm', editedTs: t - 1800 },
    { op: 'insert', row: { chat: ana, id: 'ana-react-2', ts: t - 1700, sender: ana, reactionTo: 'ana-2', emoji: '' } },
    { op: 'revoke', chat: FIXTURE_JIDS.family, id: 'fam-1', deletedAt: t - 1600 },
  ];
}
function olderHistory(nowMs) {
  const t = Math.floor(nowMs / 1000);
  const { ana } = FIXTURE_JIDS;
  return [0, 1, 2].map((i) => ({
    chat: ana,
    id: `ana-older-${i}`,
    ts: t - (300 - i) * DAY,
    sender: ana,
    text: `Older message ${i}`,
  }));
}

/**
 * `brief erase-message` (erase-helper-cached-records), like the pinned helper: offline, one transaction, the row's
 * payload scrubbed with WhatsApp's own reason kept, `brief-local-erase` otherwise, and a suppression row so later syncs
 * store nothing; refused for another account, a different binding or a send of that message still unsettled.
 */
function eraseFixtureMessage(store, req, io, Database, state, write, fail) {
  if (!state.linked || !req.chatJid || !req.messageId || !existsSync(join(store, 'wacli.db'))) return fail();
  const db = new Database(join(store, 'wacli.db'));
  try {
    const binding = db.prepare('SELECT account_jid,store_binding FROM brief_store_binding WHERE singleton=1').get();
    if (binding && (binding.account_jid !== req.accountJid || binding.store_binding !== req.storeBinding)) {
      io.stderr.write('store-binding-mismatch\n');
      return 1;
    }
    const unsettled = db
      .prepare("SELECT 1 FROM brief_operations WHERE native_id=? AND state IN ('uploading','started') LIMIT 1")
      .get(req.messageId);
    if (unsettled) {
      io.stderr.write('send-unsettled\n');
      return 1;
    }
    const now = Math.floor(fixtureNow() / 1000);
    const erased = db.transaction(() => {
      const row = db
        .prepare('SELECT payload_purged_at,deleted_at,deletion_reason FROM messages WHERE chat_jid=? AND msg_id=?')
        .get(req.chatJid, req.messageId);
      const live = !!row && row.payload_purged_at === null;
      if (live)
        db.prepare(
          `UPDATE messages SET text='',display_text='',media_caption=NULL,filename=NULL,direct_path=NULL,media_key=NULL,
           payload_purged_at=?,deleted_at=COALESCE(deleted_at,?),deletion_reason=COALESCE(deletion_reason,'brief-local-erase')
           WHERE chat_jid=? AND msg_id=?`,
        ).run(now, now, req.chatJid, req.messageId);
      db.prepare(
        "INSERT OR IGNORE INTO message_payload_purges(chat_jid,msg_id,purged_at,deleted_at,deletion_reason) VALUES(?,?,?,?,'brief-local-erase')",
      ).run(req.chatJid, req.messageId, now, now);
      return live;
    })();
    return write({ erased, remaining: 0, checkpoint: 'truncated' });
  } finally {
    db.close();
  }
}

function insertMessage(db, m) {
  db.prepare(
    `INSERT OR IGNORE INTO messages(chat_jid,chat_name,msg_id,sender_jid,sender_name,ts,from_me,text,display_text,quoted_msg_id,is_forwarded,
    reaction_to_id,reaction_emoji,media_type,media_caption,filename,mime_type,direct_path,media_key,file_length,media_unavailable_at,
    revoked,deleted_for_me,deleted_at,deletion_reason,edited,edited_ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    m.chat,
    null,
    m.id,
    m.sender ?? null,
    m.fromMe ? 'me' : null,
    m.ts,
    m.fromMe ? 1 : 0,
    m.text ?? null,
    m.text ?? null,
    m.quoted ?? null,
    0,
    m.reactionTo ?? null,
    m.emoji ?? null,
    m.mediaType ?? null,
    m.caption ?? null,
    m.filename ?? null,
    m.mime ?? null,
    m.directPath ?? null,
    m.mediaKey ? Buffer.from('fixture-key') : null,
    m.fileLength ?? null,
    m.unavailableAt ?? null,
    m.revoked ? 1 : 0,
    0,
    m.deletedAt ?? null,
    m.deletionReason ?? null,
    0,
    0,
  );
  if (m.poll)
    db.prepare('INSERT OR IGNORE INTO polls(chat_jid,msg_id,question,options_json,created_ts) VALUES(?,?,?,?,?)').run(
      m.chat,
      m.id,
      'Where?',
      '[]',
      m.ts,
    );
}

function buildStore(Database, store, nowMs, number, scenario) {
  mkdirSync(store, { recursive: true, mode: 0o700 });
  writeFileSync(join(store, 'session.db'), 'fixture placeholder: Brief never opens this file\n', { mode: 0o600 });
  const path = join(store, 'wacli.db');
  if (existsSync(path)) return;
  const db = new Database(path);
  try {
    db.pragma('journal_mode = WAL');
    db.exec(readFileSync(SCHEMA_SQL, 'utf8'));
    if (scenario === 'schema-drift')
      db.prepare("INSERT INTO schema_migrations(version,name,applied_at) VALUES(999,'fixture drift',0)").run();
    const { ana, ben, carla, family, bookClub, channel } = FIXTURE_JIDS;
    const me = `${number}@s.whatsapp.net`;
    const chat = db.prepare('INSERT OR REPLACE INTO chats(jid,kind,name) VALUES(?,?,?)');
    if (scenario === 'self-lid-check') chat.run(me, 'dm', 'Saved self chat');
    chat.run(ana, 'dm', 'Ana Silva');
    chat.run(ben, 'dm', null);
    chat.run(carla, 'dm', null);
    if (scenario === 'partial-membership') chat.run('99900000001@s.whatsapp.net', 'dm', 'Declined member');
    if (scenario === 'media') chat.run(MEDIA_CHAT_JID, 'dm', mediaDeclaration().chat);
    // Real wacli drifts a group chat's chats.name to whoever wrote last; groups.name keeps the subject.
    chat.run(family, 'group', 'Carla');
    chat.run(bookClub, 'group', 'Book club');
    chat.run(channel, 'newsletter', 'Local news');
    if (scenario === 'chat-navigation') {
      db.prepare('UPDATE chats SET muted_until=? WHERE jid=?').run(Math.floor(nowMs / 1000) + 2 * DAY, ana);
      db.prepare('UPDATE chats SET muted_until=-1 WHERE jid=?').run(family);
    }
    const group = db.prepare('INSERT OR REPLACE INTO groups(jid,name,updated_at) VALUES(?,?,0)');
    const member = db.prepare('INSERT OR REPLACE INTO group_participants(group_jid,user_jid,updated_at) VALUES(?,?,0)');
    group.run(family, scenario === 'source-timelines' ? 'Weekend plans' : 'Family');
    for (const j of [me, ana, ben, carla]) member.run(family, j);
    group.run(bookClub, 'Book club');
    for (const j of [me, ana, ben]) member.run(bookClub, j);
    const contact = db.prepare(
      'INSERT OR REPLACE INTO contacts(jid,phone,push_name,full_name,first_name,business_name,updated_at) VALUES(?,?,?,?,?,?,0)',
    );
    contact.run(ana, '14155551234', 'ana', 'Ana Silva', 'Ana', null);
    contact.run(ben, '14155552672', 'Ben', null, null, null);
    contact.run(carla, null, 'Carla', null, null, null);
    if (scenario === 'partial-membership')
      contact.run('99900000001@s.whatsapp.net', '99900000001', 'Declined member', 'Declined member', 'Declined', null);
    db.prepare(
      "INSERT INTO status_messages(msg_id,sender_jid,sender_name,ts,from_me,text) VALUES('status-1',?,?,?,0,'On holiday')",
    ).run(ana, 'Ana', Math.floor(nowMs / 1000) - DAY);
    db.transaction(() => {
      if (scenario === 'source-timelines') {
        const midday = Math.floor(nowMs / 1000) - DAY + 17 * 3600;
        insertMessage(db, {
          chat: family,
          id: 'weekend-original',
          ts: midday - 120,
          sender: me,
          fromMe: true,
          text: 'Did we get a table for Saturday?',
        });
        insertMessage(db, {
          chat: family,
          id: 'weekend-confirmed',
          ts: midday + 42 * 60,
          sender: ana,
          text: 'I’ve booked a table for the group.',
          quoted: 'weekend-original',
        });
        insertMessage(db, {
          chat: family,
          id: 'weekend-reaction',
          ts: midday + 43 * 60,
          sender: ben,
          reactionTo: 'weekend-confirmed',
          emoji: '❤️',
        });
      } else {
        for (const m of initialMessages(nowMs, number)) insertMessage(db, m);
      }
      if (scenario === 'self-lid-check')
        insertMessage(db, {
          chat: me,
          id: 'self-earlier-1',
          ts: Math.floor(nowMs / 1000) - DAY,
          sender: me,
          fromMe: true,
          text: 'Earlier self note',
        });
      if (scenario === 'partial-membership')
        insertMessage(db, {
          chat: '99900000001@s.whatsapp.net',
          id: 'declined-1',
          ts: Math.floor(nowMs / 1000) - DAY,
          sender: '99900000001@s.whatsapp.net',
          text: 'Fixture participant awaiting group invite',
        });
      if (scenario === 'media') for (const m of mediaMessages(nowMs)) insertMessage(db, m);
      if (scenario === 'source-formatting')
        insertMessage(db, {
          chat: ben,
          id: 'ben-formatted',
          ts: Math.floor(nowMs / 1000) - DAY + 10,
          sender: ben,
          text: FIXTURE_FORMATTED,
        });
    })();
    // One starred message, so fixture runs exercise Inbox Starred (consolidate-inbox-filters).
    db.prepare('INSERT INTO starred(chat_jid,msg_id,sender_jid,from_me,starred_at) VALUES(?,?,?,0,?)').run(
      ana,
      'ana-1',
      ana,
      Math.floor(nowMs / 1000) - DAY,
    );
  } finally {
    db.close();
  }
}

function applySync(Database, store, index, nowMs) {
  const delta = syncDelta(index, nowMs);
  if (!delta.length) return;
  const db = new Database(join(store, 'wacli.db'));
  try {
    db.transaction(() => {
      for (const d of delta) {
        if (d.op === 'insert') insertMessage(db, d.row);
        else if (d.op === 'edit')
          db.prepare(
            `UPDATE messages SET text=?,display_text=?,edited=1,edited_ts=? WHERE chat_jid=? AND msg_id=?
             AND NOT EXISTS (SELECT 1 FROM message_payload_purges p WHERE p.chat_jid=messages.chat_jid AND p.msg_id=messages.msg_id)`,
          ).run(d.text, d.text, d.editedTs, d.chat, d.id);
        else if (d.op === 'revoke') revokeMessage(db, d);
      }
    })();
  } finally {
    db.close();
  }
}

/**
 * WhatsApp's revoke (deleted for everyone): the payload goes and the row stays as a tombstone, never dated before the
 * message itself. No `chat` matches any chat. Returns the rows changed.
 */
function revokeMessage(db, { chat, id, deletedAt }) {
  return db
    .prepare(
      "UPDATE messages SET text='',display_text='This message was deleted',revoked=1,deleted_at=MAX(?,ts+1),deletion_reason='whatsapp-revoke' WHERE msg_id=? AND (? IS NULL OR chat_jid=?)",
    )
    .run(deletedAt, id, chat ?? null, chat ?? null).changes;
}

/** The `.fixture-revoke` gate: revoke one message by its fixture ID (the corpus's IDs are unique across chats). */
function revokeGatedMessage(Database, store, id, deletedAt) {
  const db = new Database(join(store, 'wacli.db'));
  try {
    return revokeMessage(db, { id, deletedAt });
  } finally {
    db.close();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/**
 * Run one wacli command against the fixture. `io.stdout/stderr` are writable
 * streams; resolves to the exit code. `signal` stops a hanging scenario.
 */
export async function runWacliFixture(argv, env, io, Database, signal) {
  if (env.WACLI_STUB_LOG) {
    try {
      writeFileSync(env.WACLI_STUB_LOG, JSON.stringify(argv) + '\n', { flag: 'a' });
    } catch {
      /* best effort */
    }
  }
  const store = flag(argv, '--store') ?? env.WACLI_STORE_DIR;
  const scenario = env.WACLI_STUB_SCENARIO || 'default';
  const nowMs = fixtureNow(env);
  const events = argv.includes('--events');
  const json = argv.includes('--json');
  const emit = (event, data) => {
    if (events) io.stderr.write(JSON.stringify({ event, ...(data ? { data } : {}), ts: Date.now() }) + '\n');
  };
  const ok = (data) => {
    if (json) io.stdout.write(JSON.stringify({ success: true, data, error: null }) + '\n');
    return 0;
  };
  // Like wacli v0.19.0: a failure's envelope goes to stderr, with stdout left empty.
  const fail = (message) => {
    emit('error', { message });
    if (json) io.stderr.write(JSON.stringify({ success: false, data: null, error: message }) + '\n');
    return 1;
  };
  const hang = async () => {
    while (!signal?.aborted) await sleep(50);
    return 1;
  };
  if (!store) return fail('--store is required');
  const words = argv.filter(
    (a, i) =>
      !a.startsWith('--') &&
      !(
        i > 0 &&
        [
          '--store',
          '--chat',
          '--id',
          '--output',
          '--requests',
          '--count',
          '--wait',
          '--idle-exit',
          '--qr-format',
          '--presence-mode',
          '--max-reconnect',
          '--timeout',
          '--lock-wait',
          '--before',
          '--limit',
        ].includes(argv[i - 1])
      ),
  );
  const command = words.join(' ');
  let state = readState(store);
  const number =
    env.WACLI_STUB_ACCOUNT === 'work' || scenario === 'mismatch' ? FIXTURE_NUMBERS.work : FIXTURE_NUMBERS.personal;

  // Gate file `.fixture-logout`: the phone removes the linked device mid-session. The next call (pairing aside)
  // consumes the file and loses the link, as the logged-out scenario's sync does: `auth status` and `auth logout`
  // answer as unlinked; every other call reports `logged_out` and fails, a Brief command before any dispatch.
  const logoutGate = join(store, '.fixture-logout');
  if (command !== 'auth' && existsSync(logoutGate)) {
    rmSync(logoutGate, { force: true });
    state = { ...state, linked: false };
    writeState(store, state);
    if (command !== 'auth status' && command !== 'auth logout') {
      if (command.startsWith('brief ')) await briefInput(io.stdin).catch(() => undefined);
      if (command === 'sync' && events) io.stderr.write(JSON.stringify({ event: 'connected', ts: Date.now() }) + '\n');
      io.stderr.write(
        JSON.stringify({ event: 'logged_out', data: { reason: 'removed from phone' }, ts: Date.now() }) + '\n',
      );
      return command === 'sync' ? ok({}) : 1;
    }
  }

  if (
    command === 'brief recipient-check' ||
    command === 'brief execute' ||
    command === 'brief operation-status' ||
    command === 'brief erase-message'
  ) {
    return runBriefFixture(command, store, env, io, Database, state, number);
  }

  if (command === 'auth') {
    if (scenario === 'passkey') {
      emit('auth_starting');
      return fail('WhatsApp requested passkey verification; passkey pairing is not supported yet');
    }
    emit('auth_starting');
    const gap = Number(env.WACLI_STUB_QR_MS ?? 300);
    if (scenario === 'pair-timeout') {
      for (let i = 1; !signal?.aborted; i++) {
        emit('qr_code', { code: `2@fixture-qr-${i},${number},pair-timeout` });
        await sleep(gap);
      }
      return 1;
    }
    for (let i = 1; i <= 2; i++) {
      emit('qr_code', { code: `2@fixture-qr-${i},${number}` });
      await sleep(gap);
      if (signal?.aborted) return 1;
    }
    buildStore(Database, store, nowMs, number, scenario);
    writeState(store, { ...state, number, linked: true });
    emit('connected', { jid: `${number}@s.whatsapp.net` });
    emit('history_sync', { conversations: 6 });
    // A real first history sync runs for minutes after the scan.
    for (let waited = 0; waited < Number(env.WACLI_STUB_BOOTSTRAP_MS ?? 0) && !signal?.aborted; waited += 250) {
      emit('progress', { stage: 'history' });
      await sleep(250);
    }
    return 0;
  }
  if (command === 'auth status') {
    return ok(
      state.linked && state.number
        ? {
            authenticated: true,
            linked_jid: `${state.number}@s.whatsapp.net`,
            phone: state.number,
            ...(scenario === 'self-lid-check' && (state.briefChecks ?? 0) > 0
              ? { linked_lid: '123456789012345@lid' }
              : {}),
          }
        : { authenticated: false },
    );
  }
  if (command === 'auth logout') {
    if (scenario === 'offline') return fail('failed to connect: dial tcp: lookup web.whatsapp.com: no such host');
    writeState(store, { ...state, linked: false });
    return ok({ logged_out: true });
  }
  if (!state.linked) return fail('not authenticated; run `wacli auth`');
  if (command === 'sync') {
    if (scenario === 'locked') return fail('store is locked (another wacli is running?): store locked');
    if (scenario === 'offline') return fail('failed to connect: dial tcp: lookup web.whatsapp.com: no such host');
    if (scenario === 'stall') {
      emit('connected');
      return hang();
    }
    if (scenario === 'malformed') {
      io.stderr.write('{"event":\n');
      return 0;
    }
    if (scenario === 'logged-out') {
      emit('connected');
      emit('logged_out', { reason: 'removed from phone' });
      writeState(store, { ...state, linked: false });
      return ok({});
    }
    emit('connected');
    applySync(Database, store, state.syncs ?? 0, nowMs);
    // Gate file `.fixture-revoke` (one fixture message ID): its sender deletes it for everyone; this sync tombstones it.
    const revokeGate = join(store, '.fixture-revoke');
    if (existsSync(revokeGate)) {
      const id = readFileSync(revokeGate, 'utf8').trim();
      rmSync(revokeGate, { force: true });
      // A non-JSON stderr line (the client ignores it) marks an ID that matched nothing, so a mistyped gate is visible.
      if (!id || !revokeGatedMessage(Database, store, id, Math.floor(nowMs / 1000)))
        io.stderr.write('fixture-revoke-unmatched\n');
    }
    writeState(store, { ...readState(store), syncs: (state.syncs ?? 0) + 1 });
    emit('offline_sync_completed', { count: 0 });
    return ok({});
  }
  if (command === 'history backfill') {
    const chat = flag(argv, '--chat');
    emit('connected');
    emit('backfill_requesting', { chat_jid: chat, count: 500, request: 1 });
    if (chat !== FIXTURE_JIDS.ana) return fail(`history request timed out: no response for anchor (chat ${chat})`);
    const history = state.history ?? {};
    if (history[chat]) {
      emit('backfill_stopped', { chat_jid: chat, reason: 'no_older_messages_added' });
      return ok({ chat, requests_sent: 1, responses_seen: 1, messages_added: 0, messages_synced: 0 });
    }
    const db = new Database(join(store, 'wacli.db'));
    try {
      db.transaction(() => {
        for (const m of olderHistory(nowMs)) insertMessage(db, m);
      })();
    } finally {
      db.close();
    }
    writeState(store, { ...readState(store), history: { ...history, [chat]: true } });
    emit('backfill_response', { chat_jid: chat, conversations: 1, messages: 3 });
    emit('backfill_stopped', { chat_jid: chat, reason: 'start_of_history_reached' });
    return ok({ chat, requests_sent: 1, responses_seen: 1, messages_added: 3, messages_synced: 3 });
  }
  if (command === 'media download') {
    const chat = flag(argv, '--chat'),
      id = flag(argv, '--id'),
      output = flag(argv, '--output');
    const db = new Database(join(store, 'wacli.db'), { readonly: true });
    let row;
    try {
      row = db
        .prepare(
          'SELECT ts,media_type,direct_path,file_length,media_unavailable_at FROM messages WHERE chat_jid=? AND msg_id=?',
        )
        .get(chat, id);
    } finally {
      db.close();
    }
    if (!row || !row.media_type || !row.direct_path)
      return fail('message has no downloadable media metadata (run `wacli sync` first)');
    if ((row.file_length ?? 0) > 100 * MIB) return fail('media too large; maximum download size is 104857600 bytes');
    if (row.media_unavailable_at) return fail('download failed with status code 410'); // wacli v0.19.0's text for media off WhatsApp's servers
    // Like WhatsApp's servers: media older than about four weeks is gone (a real account answered 403).
    if (row.ts < Math.floor(nowMs / 1000) - 30 * DAY) return fail('download failed with status code 403');
    if (env.WACLI_STUB_MEDIA_HANG === '1') return hang();
    const bytes = declaredMediaBytes(chat, id) ?? Buffer.from(`fixture-media:${id}\n`.repeat(64));
    mkdirSync(dirname(output), { recursive: true });
    const tmp = join(dirname(output), `.wacli-download-${process.pid}`);
    writeFileSync(tmp, bytes);
    renameSync(tmp, output);
    return ok({
      chat,
      id,
      path: output,
      bytes: bytes.length,
      media_type: row.media_type,
      downloaded: true,
      read_only: true,
      recorded: false,
    });
  }
  if (command === 'media retry') {
    // The phone re-uploads what wacli asks for (ListPendingMediaBefore: newest first). Knobs: phone-gone, phone-silent.
    if (argv.includes('--read-only')) return fail('media retry is not available in --read-only mode');
    const chat = flag(argv, '--chat'),
      before = Date.parse(`${flag(argv, '--before')}T00:00:00Z`) / 1000,
      limit = Number(flag(argv, '--limit') ?? 0);
    const db = new Database(join(store, 'wacli.db'));
    const outcomes = [];
    try {
      const rows = db
        .prepare(
          `SELECT rowid,chat_jid,msg_id,media_type FROM messages WHERE COALESCE(media_type,'')!='' AND COALESCE(direct_path,'')!=''
        AND media_key IS NOT NULL AND length(media_key)>0 AND COALESCE(local_path,'')='' AND deleted_at IS NULL AND media_unavailable_at IS NULL
        AND ts<? AND chat_jid=? ORDER BY ts DESC, rowid DESC LIMIT ?`,
        )
        .all(before, chat, limit > 0 ? limit : -1);
      for (const r of rows) {
        if (scenario === 'phone-silent') {
          outcomes.push({ chat_jid: r.chat_jid, msg_id: r.msg_id, status: 'no_response' });
          continue;
        }
        if (scenario === 'phone-gone') {
          db.prepare('UPDATE messages SET media_unavailable_at=? WHERE rowid=?').run(Math.floor(nowMs / 1000), r.rowid);
          outcomes.push({ chat_jid: r.chat_jid, msg_id: r.msg_id, status: 'not_on_phone' });
          continue;
        }
        const safe = (s) => s.replace(/[^A-Za-z0-9._-]/g, '_');
        const dir = join(store, 'media', safe(r.chat_jid), safe(r.msg_id), safe(r.media_type));
        mkdirSync(dir, { recursive: true });
        const path = join(dir, 'media.bin');
        const bytes =
          declaredMediaBytes(r.chat_jid, r.msg_id) ?? Buffer.from(`fixture-reuploaded:${r.msg_id}\n`.repeat(64));
        writeFileSync(path, bytes);
        db.prepare('UPDATE messages SET local_path=? WHERE rowid=?').run(path, r.rowid);
        outcomes.push({ chat_jid: r.chat_jid, msg_id: r.msg_id, status: 'recovered', path, bytes: bytes.length });
      }
    } finally {
      db.close();
    }
    const n = (s) => outcomes.filter((o) => o.status === s).length;
    return ok({
      requested: outcomes.length,
      recovered: n('recovered'),
      not_on_phone: n('not_on_phone'),
      no_response: n('no_response'),
      failed: 0,
      outcomes,
    });
  }
  return fail(`fixture wacli does not support: ${command}`);
}
