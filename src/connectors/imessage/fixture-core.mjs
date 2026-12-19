/**
 * The ONE iMessage fixture: a corpus plus an imsg v0.8.1 JSON-RPC responder.
 *
 * Plain JavaScript on purpose. The spawned stub (seeds/imsg-fixture/imsg-stub.mjs,
 * run by node or by Electron as node) and the in-process fake used by unit
 * tests (test-fixtures.ts) both answer from this module, so the two fakes can
 * never disagree about content (the Gmail lesson in CLAUDE.md).
 *
 * Wire shapes follow imsg v0.8.1 (RPCPayloads.swift, OutputModels.swift):
 * history is newest first, `start` inclusive, `end` exclusive, `limit`
 * defaults to 50 and chats.list's to 20, tapbacks ride inside `reactions`,
 * an outgoing row's `sender` is the counterpart, and attachments carry
 * `filename`, `transfer_name`, `uti`, `mime_type`, `total_bytes`,
 * `is_sticker`, `original_path` and `missing`. Timestamps are anchored to
 * "now" so the corpus never ages out of a window.
 *
 * Scenarios: default, stall (a full
 * page sharing one millisecond), malformed (a row without a guid), wrong-chat,
 * exit (the helper dies on its first history call), slow (delayed replies),
 * shared-landline (a text from the Parks' home line), later-arrival (one more
 * incoming chat-1 message, FX-LATE-0001, at the anchor), media (the chat
 * "UAT media" holding the shared benign corpus files that
 * src/connectors/testing/media/acquisition.json declares; complete-uat-ws07 D2),
 * source-formatting (one more alice message, FIXTURE_FORMATTED; preserve-source-formatting 6.1),
 * and send failure/uncertain outcomes for the explicit send path. A send
 * scenario applies to every part; `sendSequence` (IMSG_STUB_SEND_SEQUENCE) gives
 * each send call its own outcome instead (complete-uat-ws08-compose-sending D8).
 */
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ATTACHMENTS_ROOT = fileURLToPath(
  new URL('../../../seeds/imsg-fixture/attachments', import.meta.url),
);
/** The shared benign media corpus and its declaration (`acquisition.json`). */
export const MEDIA_CORPUS_ROOT = fileURLToPath(new URL('../testing/media', import.meta.url));
/**
 * `source-formatting` (preserve-source-formatting 6.1, dev-only): alice's chat
 * holds this plain text, three lines that look like Markdown but are not.
 */
export const FIXTURE_FORMATTED = '1) Sushi\n# 1 pick is tacos\nPut <your name> on the booking';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ME = 'me@icloud.example';
const iso = (ms) => new Date(ms).toISOString();
const MIME = {
  jpg: ['public.jpeg', 'image/jpeg'],
  pdf: ['com.adobe.pdf', 'application/pdf'],
  mov: ['com.apple.quicktime-movie', 'video/quicktime'],
  txt: ['public.plain-text', 'text/plain'],
  png: ['public.png', 'image/png'],
  mp4: ['public.mpeg-4', 'video/mp4'],
  m4a: ['com.apple.m4a-audio', 'audio/mp4'],
};

function attachment(root, rel, declared) {
  const path = join(root, rel);
  let size = declared;
  let missing = true;
  try {
    const s = statSync(path);
    if (s.isFile()) {
      missing = false;
      size = s.size;
    }
  } catch {
    /* absent original */
  }
  const [uti, mime] = MIME[rel.split('.').pop()] ?? ['public.data', 'application/octet-stream'];
  return {
    filename: `~/Library/Messages/Attachments/${rel}`,
    transfer_name: basename(rel),
    uti,
    mime_type: mime,
    total_bytes: size,
    is_sticker: false,
    original_path: path,
    missing,
  };
}

/**
 * The per-part send outcomes: `accept` (the default reply) and the send scenarios. A sequence entry may drop the
 * `send-` prefix (`accept,post-native-exit`).
 */
export const SEND_OUTCOMES = [
  'accept',
  'send-before-dispatch-fail',
  'send-automation-denied',
  'send-post-native-exit',
  'send-post-native-hold',
  'send-malformed-reply',
  'send-missing-guid',
];

/**
 * Messages refusing Brief's Automation (Apple Events error -1743), answered before anything is sent. The one place
 * that shapes it, as the pinned imsg v0.8.1 reports it (docs/sources/imessage.md, "Automation denial"): its osascript
 * fallback's refused run, `<range>: execution error: <message> (-1743)`, wrapped as `AppleScript failed: …` in a
 * JSON-RPC internal error's `data`.
 */
export const AUTOMATION_DENIED = {
  code: -32603,
  message: 'Internal error',
  data: 'AppleScript failed: 18:68: execution error: Not authorized to send Apple events to Messages. (-1743)',
};

/** IMSG_STUB_SEND_SEQUENCE: a comma list of SEND_OUTCOMES, or null when unset. An unknown name throws. */
export function parseSendSequence(value) {
  if (!value || !value.trim()) return null;
  return value.split(',').map((raw) => {
    const name = raw.trim();
    const outcome = SEND_OUTCOMES.find((known) => known === name || known === `send-${name}`);
    if (!outcome) throw new Error(`IMSG_STUB_SEND_SEQUENCE: unknown send outcome ${JSON.stringify(name)}`);
    return outcome;
  });
}

/**
 * One declared media attachment (acquisition.json `imessage.attachments[n]`): the
 * corpus file's bytes under `root`, reported under the declared readable name. A
 * null file is an original absent from Messages.
 */
function mediaAttachment(root, entry, n) {
  const dir = `md/${String(n + 1).padStart(2, '0')}/FX-MEDIA-${n + 1}`;
  const path = entry.file === null ? join(root, 'absent', dir, entry.filename) : join(root, entry.file);
  let size = 24_576;
  let missing = true;
  try {
    const s = statSync(path);
    if (s.isFile()) {
      missing = false;
      size = s.size;
    }
  } catch {
    /* absent original */
  }
  const [uti, mime] = MIME[entry.filename.split('.').pop()] ?? ['public.data', 'application/octet-stream'];
  return {
    filename: `~/Library/Messages/Attachments/${dir}/${entry.filename}`,
    transfer_name: entry.filename,
    uti,
    mime_type: mime,
    total_bytes: size,
    is_sticker: false,
    original_path: path,
    missing,
  };
}

/** Build the corpus: chat rows and each chat's history, newest first. */
export function buildImsgCorpus({ now = Date.now(), scenario = 'default', attachmentsRoot } = {}) {
  // The media scenario reads the corpus folder unless the caller names an attachments root.
  const mediaRoot = attachmentsRoot ?? MEDIA_CORPUS_ROOT;
  attachmentsRoot ??= DEFAULT_ATTACHMENTS_ROOT;
  const chats = [];
  const history = new Map();
  const chat = (id, guid, identifier, name, service, participants, messages) => {
    const rows = messages.map((m) => ({
      id: m.id,
      chat_id: id,
      guid: m.guid,
      sender: m.sender ?? participants[0] ?? '',
      is_from_me: m.fromMe ?? false,
      text: m.text ?? '',
      created_at: iso(m.at),
      attachments: m.attachments ?? [],
      reactions: m.reactions ?? [],
      // The receiving handle is on every Family message and on outgoing ones
      // elsewhere, so the corpus also has incoming rows that report none.
      ...(m.fromMe || guid.includes('chat-family') ? { destination_caller_id: ME } : {}),
      ...(m.replyTo ? { reply_to_guid: m.replyTo, thread_originator_guid: m.replyTo } : {}),
      chat_guid: guid,
      chat_identifier: identifier,
      chat_name: name,
      participants,
      is_group: guid.includes(';+;'),
    }));
    rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
    const last = rows.length ? rows[0].created_at : iso(0);
    chats.push({
      id,
      identifier,
      guid,
      name: name || identifier,
      service,
      last_message_at: last,
      participants,
      is_group: guid.includes(';+;'),
    });
    history.set(id, rows);
  };
  const anna = '+14155551234';
  const t1 = now - 2 * DAY;
  chat(
    1,
    `iMessage;-;${anna}`,
    anna,
    '',
    'iMessage',
    [anna],
    [
      { id: 1001, guid: 'FX-AAAA-0001', text: 'hey from fixture', at: t1 },
      {
        id: 1002,
        guid: 'FX-AAAA-0002',
        text: 'second message',
        at: t1 + 60_000,
        reactions: [
          { id: 1901, type: 'like', emoji: '👍', sender: anna, is_from_me: true, created_at: iso(t1 + 90_000) },
        ],
      },
      { id: 1003, guid: 'FX-AAAA-0003', text: 'on my way', at: t1 + 120_000, fromMe: true, sender: anna },
      // later-arrival (complete-uat-ws02 D9): one incoming message at the anchor, for a relaunch during Mark all read.
      ...(scenario === 'later-arrival' ? [{ id: 1004, guid: 'FX-LATE-0001', text: 'one more thing', at: now }] : []),
    ],
  );
  chat(
    2,
    'iMessage;-;alice@example.com',
    'alice@example.com',
    '',
    'iMessage',
    ['alice@example.com'],
    [
      { id: 2001, guid: 'FX-BBBB-0001', text: 'hello from alice', at: now - DAY },
      // U+2028 and U+2029 arrive raw inside JSON strings; framing must not split on them.
      { id: 2002, guid: 'FX-BBBB-0002', text: 'any updates?\u2028line two\u2029para two', at: now - DAY + 60_000 },
      // source-formatting (preserve-source-formatting 6.1): plain text that looks like Markdown.
      ...(scenario === 'source-formatting'
        ? [{ id: 2003, guid: 'FX-FMT-0001', text: FIXTURE_FORMATTED, at: now - DAY + 120_000 }]
        : []),
    ],
  );
  if (scenario === 'malformed') delete history.get(2)[0].guid;
  if (scenario === 'wrong-chat') for (const row of history.get(2)) row.chat_id = 99;

  const family = ['+14155551234', '(508) 555-1234', 'bob@example.com', '+12025550147(smsfp)'];
  const t3 = now - 3 * HOUR;
  chat(3, 'iMessage;+;chat-family', 'chat-family', 'Family', 'iMessage', family, [
    {
      id: 3001,
      guid: 'FX-CCCC-0001',
      sender: 'bob@example.com',
      text: 'dinner at 7?',
      at: t3,
      reactions: [
        { id: 3901, type: 'love', emoji: '❤️', sender: anna, is_from_me: false, created_at: iso(t3 + 30_000) },
        { id: 3902, type: 'like', emoji: '👍', sender: anna, is_from_me: true, created_at: iso(t3 + 40_000) },
      ],
    },
    {
      id: 3002,
      guid: 'FX-CCCC-0002',
      sender: '(508) 555-1234',
      text: 'yes see you there',
      at: t3 + 60_000,
      replyTo: 'FX-CCCC-0001',
    },
    {
      id: 3003,
      guid: 'FX-CCCC-0003',
      fromMe: true,
      sender: 'bob@example.com',
      text: '',
      at: t3 + 120_000,
      attachments: [
        attachment(attachmentsRoot, 'aa/01/FX-ATT-1/photo.jpg', 0),
        attachment(attachmentsRoot, 'bb/02/FX-ATT-2/photo.jpg', 0),
        attachment(attachmentsRoot, 'cc/03/FX-ATT-3/offloaded.pdf', 48_213),
      ],
    },
    {
      id: 3004,
      guid: 'FX-CCCC-0004',
      sender: 'bob@example.com',
      text: 'the video and a note',
      at: t3 + 180_000,
      attachments: [
        attachment(attachmentsRoot, 'dd/04/FX-ATT-4/video.mov', 5_000_000),
        attachment(attachmentsRoot, 'ee/05/FX-ATT-5/note.txt', 0),
      ],
    },
  ]);
  if (scenario === 'source-timeline-reference') {
    const jonas = 'jonas@example.com';
    const meeting = Date.parse('2026-11-13T17:45:00.000Z');
    chat(
      90,
      `iMessage;-;${jonas}`,
      jonas,
      'Jonas Berg',
      'iMessage',
      [jonas],
      [
        {
          id: 90_001,
          guid: 'FX-REFERENCE-0001',
          sender: 'Jonas Berg',
          text: 'Here’s where we’re meeting.',
          at: meeting,
          attachments: [attachment(attachmentsRoot, 'ff/90/meeting-map.png', 0)],
        },
        {
          id: 90_002,
          guid: 'FX-REFERENCE-0002',
          sender: jonas,
          fromMe: true,
          text: 'Thanks. See you there!',
          at: meeting + 3 * 60_000,
          reactions: [
            {
              id: 90_101,
              type: 'like',
              emoji: '👍',
              sender: jonas,
              is_from_me: false,
              created_at: iso(meeting + 4 * 60_000),
            },
          ],
        },
        {
          id: 90_003,
          guid: 'FX-REFERENCE-0003',
          sender: 'Jonas Berg',
          text: 'See you on Saturday.',
          at: meeting + 5 * 60_000,
          replyTo: 'FX-REFERENCE-0002',
        },
      ],
    );
    const contactMessageTime = now - DAY + 17 * HOUR + 48 * 60_000;
    chat(
      91,
      `iMessage;-;${anna}`,
      anna,
      'Anna Lopez',
      'iMessage',
      [anna],
      [
        {
          id: 91_001,
          guid: 'FX-REFERENCE-CONTACT-0001',
          fromMe: true,
          text: 'Thanks. See you there!',
          at: contactMessageTime,
          reactions: [
            {
              id: 91_101,
              type: 'like',
              emoji: '👍',
              sender: anna,
              is_from_me: false,
              created_at: iso(contactMessageTime + 60_000),
            },
          ],
        },
      ],
    );
    return {
      chats: chats.filter((row) => row.id === 90 || row.id === 91),
      history: new Map([
        [90, history.get(90)],
        [91, history.get(91)],
      ]),
    };
  }
  chat(
    4,
    'SMS;-;+12025550147',
    '+12025550147',
    '',
    'SMS',
    ['+12025550147(smsfp)'],
    [{ id: 4001, guid: 'FX-DDDD-0001', text: 'Your code is 424242', at: now - 5 * HOUR }],
  );
  chat(
    5,
    'iMessage;-;long@example.com',
    'long@example.com',
    '',
    'iMessage',
    ['long@example.com'],
    Array.from({ length: 12 }, (_, i) => ({
      id: 5000 + i,
      guid: `FX-LONG-${String(i).padStart(4, '0')}`,
      text: `long chat message ${i}`,
      at: now - 30 * HOUR + i * HOUR,
    })),
  );
  for (let n = 0; n < 20; n++)
    chat(
      10 + n,
      `iMessage;-;filler${n}@example.com`,
      `filler${n}@example.com`,
      '',
      'iMessage',
      [`filler${n}@example.com`],
      [
        {
          id: 10_000 + n,
          guid: `FX-FILL-${String(n).padStart(4, '0')}`,
          text: `filler ${n}`,
          at: now - (40 + n) * HOUR,
        },
      ],
    );
  chat(
    40,
    'iMessage;-;old@example.com',
    'old@example.com',
    '',
    'iMessage',
    ['old@example.com'],
    [{ id: 40_001, guid: 'FX-OLD-0001', text: 'from long ago', at: now - 800 * DAY }],
  );
  chat(41, 'iMessage;-;empty@example.com', 'empty@example.com', '', 'iMessage', ['empty@example.com'], []);
  if (scenario === 'shared-landline') {
    // add-contact-management: a text from the Parks' home line, which the Contacts fixture puts on both Sam's and Jo's cards.
    chat(
      60,
      'iMessage;-;+16175550100',
      '+16175550100',
      '',
      'iMessage',
      ['+16175550100'],
      [{ id: 60_001, guid: 'FX-PARK-0001', text: 'dinner at the Parks on sunday', at: now - 6 * HOUR }],
    );
  }
  if (scenario === 'media') {
    // complete-uat-ws07 D2: one message per declared attachment, in declaration order, an hour before the anchor.
    const declared = JSON.parse(readFileSync(join(MEDIA_CORPUS_ROOT, 'acquisition.json'), 'utf8')).imessage;
    const media = 'media@example.com';
    chat(
      70,
      `iMessage;-;${media}`,
      media,
      declared.chat,
      'iMessage',
      [media],
      declared.attachments.map((entry, n) => ({
        id: 70_001 + n,
        guid: `FX-MEDIA-${String(n + 1).padStart(4, '0')}`,
        text: '',
        at: now - HOUR + n * 60_000,
        attachments: [mediaAttachment(mediaRoot, entry, n)],
      })),
    );
  }
  if (scenario === 'stall') {
    const at = now - 4 * HOUR;
    chat(
      50,
      'iMessage;-;stall@example.com',
      'stall@example.com',
      '',
      'iMessage',
      ['stall@example.com'],
      Array.from({ length: 7 }, (_, i) => ({ id: 50_000 + i, guid: `FX-STALL-${i}`, text: `same instant ${i}`, at })),
    );
  }
  return { chats, history };
}

/**
 * A JSON-RPC 2.0 responder over the corpus. `handle` takes one request line and
 * returns the lines to write, plus an exit code when the scenario ends the helper.
 */
export function createImsgFixtureServer({
  now,
  scenario = 'default',
  attachmentsRoot,
  delayMs = 300,
  sendStatePath = process.env.IMSG_STUB_SEND_STATE,
  sendSequence = process.env.IMSG_STUB_SEND_SEQUENCE,
} = {}) {
  const sendOutcomes = parseSendSequence(sendSequence);
  const corpus = buildImsgCorpus({ now: now ?? Date.now(), scenario, attachmentsRoot });
  let sendState = { sends: [] };
  if (sendStatePath) {
    try {
      const saved = JSON.parse(readFileSync(sendStatePath, 'utf8'));
      if (Array.isArray(saved.sends)) sendState = saved;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const persist = () => {
    if (!sendStatePath) return;
    const temp = `${sendStatePath}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(sendState), { mode: 0o600 });
    renameSync(temp, sendStatePath);
  };
  /**
   * The outcome of this send call. A sequence's position is the persisted call count (`calls`), re-read each call, so
   * it survives a helper per part and a helper restart; the last entry repeats. Without a sequence nothing changes.
   */
  const nextOutcome = () => {
    if (!sendOutcomes) return scenario;
    if (sendStatePath) {
      try {
        const saved = JSON.parse(readFileSync(sendStatePath, 'utf8'));
        if (Number.isInteger(saved.calls)) sendState.calls = saved.calls;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    const calls = sendState.calls ?? 0;
    sendState.calls = calls + 1;
    persist();
    return sendOutcomes[Math.min(calls, sendOutcomes.length - 1)];
  };
  const installSend = (entry) => {
    const { params, message } = entry;
    const service = params.service === 'sms' ? 'SMS' : 'iMessage';
    const existing = corpus.chats.find((chat) =>
      params.chat_guid
        ? chat.guid === params.chat_guid
        : params.chat_id
          ? chat.id === params.chat_id
          : chat.identifier === params.to && chat.service === service,
    );
    const address = params.to ?? existing?.identifier ?? '';
    const chatId = existing?.id ?? 80_000 + message.id;
    const chatGuid = existing?.guid ?? `${service};-;${address}`;
    const chat = existing ?? {
      id: chatId,
      identifier: address,
      guid: chatGuid,
      name: address,
      service,
      last_message_at: message.created_at,
      participants: [address],
      is_group: false,
    };
    if (!existing) corpus.chats.push(chat);
    chat.last_message_at = message.created_at;
    const row = {
      ...message,
      chat_id: chatId,
      chat_guid: chatGuid,
      chat_identifier: chat.identifier,
      chat_name: chat.name,
      participants: chat.participants,
      is_group: chat.is_group,
      sender: chat.participants[0] ?? '',
      is_from_me: true,
      destination_caller_id: ME,
      reactions: [],
      attachments: params.file ? [attachment(dirname(params.file), basename(params.file), 0)] : [],
    };
    corpus.history.set(chatId, [row, ...(corpus.history.get(chatId) ?? [])]);
    return row;
  };
  for (const entry of sendState.sends) installSend(entry);
  let subscriptions = 0;
  let historyCalls = 0;
  // Test faults (make-source-imports-resilient 15.3): silent chats, and a chat list of another form.
  const faults = { silentChats: new Set(), chatListForm: false };
  const reply = (id, result) => JSON.stringify({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) =>
    JSON.stringify({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } });
  return {
    corpus,
    faults,
    async handle(line) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        return { lines: [fail(null, -32700, 'parse error')] };
      }
      const { id = null, method, params = {} } = req;
      switch (method) {
        case 'chats.list': {
          if (faults.chatListForm) return { lines: [reply(id, { chats: 'another form' })] };
          const limit = Math.max(Number(params.limit ?? 20), 1);
          const rows = [...corpus.chats]
            .sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at))
            .slice(0, limit);
          return { lines: [reply(id, { chats: rows })] };
        }
        case 'messages.after': {
          const messages = [...corpus.history.values()]
            .flat()
            .filter((m) => m.id > params.since_rowid)
            .sort((a, b) => a.id - b.id)
            .slice(0, params.limit);
          return {
            lines: [reply(id, { messages, next_rowid: messages.at(-1)?.id ?? params.since_rowid, has_more: false })],
          };
        }
        case 'messages.history': {
          historyCalls++;
          if (scenario === 'exit') return { lines: [], exit: 3 };
          if (scenario === 'slow') await new Promise((r) => setTimeout(r, delayMs));
          if (typeof params.chat_id !== 'number') return { lines: [fail(id, -32602, 'chat_id is required')] };
          // A silent chat: the request never gets an answer.
          if (faults.silentChats.has(params.chat_id)) return { lines: [] };
          const start = params.start === undefined ? -Infinity : Date.parse(params.start);
          const end = params.end === undefined ? Infinity : Date.parse(params.end);
          if (Number.isNaN(start) || Number.isNaN(end)) return { lines: [fail(id, -32602, 'invalid ISO date')] };
          const limit = Math.max(Number(params.limit ?? 50), 1);
          const rows = (corpus.history.get(params.chat_id) ?? [])
            .filter((m) => {
              const t = Date.parse(m.created_at);
              return !(t < start) && t < end;
            })
            .slice(0, limit)
            .map((m) => (params.attachments === true ? m : { ...m, attachments: [] }));
          return { lines: [reply(id, { messages: rows })] };
        }
        case 'watch.subscribe': {
          subscriptions++;
          const event = {
            jsonrpc: '2.0',
            method: 'watch.message',
            params: { message: { ...corpus.history.get(1)[0], id: 9001, guid: 'FX-WATCH-0001', text: 'live update' } },
          };
          return { lines: [reply(id, { subscription: subscriptions }), JSON.stringify(event)] };
        }
        case 'watch.unsubscribe':
          return { lines: [reply(id, { ok: true })] };
        case 'search':
          return { lines: [reply(id, { messages: [] })] };
        case 'send': {
          const targetCount =
            Number(typeof params.to === 'string') +
            Number(typeof params.chat_guid === 'string') +
            Number(typeof params.chat_id === 'number');
          const partCount = Number(typeof params.text === 'string') + Number(typeof params.file === 'string');
          if (
            targetCount !== 1 ||
            partCount !== 1 ||
            !['imessage', 'sms'].includes(params.service) ||
            params.transport !== 'applescript'
          ) {
            return {
              lines: [fail(id, -32602, 'send requires one target, one part, service, and applescript transport')],
            };
          }
          const outcome = nextOutcome();
          if (outcome === 'send-before-dispatch-fail')
            return { lines: [fail(id, -32001, 'fixture pre-dispatch failure')] };
          if (outcome === 'send-automation-denied')
            return { lines: [fail(id, AUTOMATION_DENIED.code, AUTOMATION_DENIED.message, AUTOMATION_DENIED.data)] };
          const sequence = sendState.sends.length + 1;
          const message = {
            id: 50_000 + sequence,
            guid: `FX-SEND-${String(sequence).padStart(4, '0')}`,
            text: params.text ?? '',
            created_at: iso(Date.now()),
          };
          const entry = { params, message };
          sendState.sends.push(entry);
          installSend(entry);
          persist();
          if (outcome === 'send-post-native-hold') return { lines: [], hold: true };
          if (outcome === 'send-post-native-exit') return { lines: [], exit: 7 };
          if (outcome === 'send-malformed-reply') return { lines: ['{not-json}'], exit: 7 };
          if (outcome === 'send-missing-guid' || params.file)
            return { lines: [reply(id, { ok: true, transport: 'applescript' })] };
          return { lines: [reply(id, { ok: true, guid: message.guid, id: message.id, transport: 'applescript' })] };
        }
        default:
          return { lines: [fail(id, -32601, `fixture: method not implemented: ${method}`)] };
      }
    },
    historyCalls: () => historyCalls,
  };
}
