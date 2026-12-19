import { afterEach, expect, it, vi } from 'vitest';
import { readWaJs } from './waRead';
import { messageRowShape } from './shapes';
const jid = '12345678@lid',
  own = '5551234567';
const msg = { type: 'chat', id: { id: 'ABCD', remote: jid, fromMe: false }, body: 'hello', t: 4 };
function setup(messages: unknown[], unreadCount = 1) {
  const chat = { id: jid, lastReceivedKey: msg.id, unreadCount, msgs: { getModelsArray: () => [] } };
  const getMessages = vi.fn(async () => messages);
  vi.stubGlobal('WPP', {
    conn: { getMyUserWid: () => ({ user: own }), getMyUserLid: () => '1234@lid' },
    whatsapp: { ChatStore: { getModelsArray: () => [chat] } },
    chat: { get: () => chat, getMessages },
  });
  return getMessages;
}
afterEach(() => vi.unstubAllGlobals());
it('reads an unread chat without activating it and deduplicates keys', async () => {
  const get = setup([msg, msg]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({
    rows: [{ text: 'hello', dataId: 'false_12345678@lid_ABCD' }],
    partial: false,
  });
  expect(get).toHaveBeenCalledWith(jid, { count: 50 });
});
it('keeps a gap on empty or wrong-chat history', async () => {
  setup([{ ...msg, id: { ...msg.id, remote: '88888888@lid' } }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [], partial: true, start: false });
});
it('refuses an account switch', async () => {
  setup([msg]);
  await expect(readWaJs({ mode: 'messages', own: '12345678', jid })).rejects.toThrow();
});
it('maps the WA-JS edit revision to protect newer bodies', async () => {
  setup([{ ...msg, latestEditMsgKey: {}, latestEditSenderTimestampMs: 15000 }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ edited: true, editTime: 15000 }] });
});
it('keeps the provider direction suffix on self messages', async () => {
  const key = 'true_' + jid + '_ABCD_out';
  setup([{ ...msg, id: { ...msg.id, fromMe: true, _serialized: key } }], 0);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ dataId: key }] });
});
it('coalesces an event during a read and detaches the listener', async () => {
  const get = setup([msg]);
  let update: ((m: typeof msg) => void) | undefined;
  const off = vi.fn();
  Object.assign((globalThis as unknown as { WPP: { whatsapp: object } }).WPP.whatsapp, {
    MsgStore: {
      on: (_: string, fn: typeof update) => {
        update = fn;
      },
      off,
    },
  });
  get.mockImplementationOnce(async () => {
    update!(msg);
    update!(msg);
    return [];
  });
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ partial: false });
  expect(get).toHaveBeenCalledTimes(2);
  expect(off).toHaveBeenCalledWith(expect.any(String), update);
});
it('preserves an explicitly empty body separately from missing evidence', async () => {
  setup([{ ...msg, body: '' }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ evidence: 'field', text: '' }] });
});
it('reads interactive captions and distinguishes empty history notices from protected messages', async () => {
  setup([{ ...msg, type: 'interactive', caption: 'Details' }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ text: 'Details', skipped: false }] });
  const notice = { ...msg, type: 'message_history_notice', body: undefined };
  setup([notice]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({
    rows: [{ historyNotice: true, skipped: true }],
  });
  setup([{ ...notice, isViewOnce: true }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({
    rows: [{ historyNotice: false, skipped: true }],
  });
});
// messaging-polish D2: WhatsApp's own album link, from the task 10 probe (docs/sources/whatsapp.md#albums).
const ALBUM = '3A00000000000000AAAA';
const photo = { ...msg, type: 'image', body: undefined, caption: undefined, mimetype: 'image/jpeg', size: 10 };
const parent = (id: string, remote = jid) => ({
  fromMe: false,
  remote,
  id,
  // The phone form of the participant: the bare id is the link, never this key.
  _serialized: `false_${remote}_${id}_5551234567@c.us`,
});
it('an album member row carries albumKey', async () => {
  setup([{ ...photo, associationType: 'MEDIA_ALBUM', parentMsgKey: parent(ALBUM) }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({
    rows: [{ album: ALBUM, hdOf: null, media: { type: 'image' }, skipped: false }],
  });
});
it('a single photo has none', async () => {
  setup([photo]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ album: null, hdOf: null }] });
  // A link to another chat, or an id outside the message-id pattern, gives no key.
  for (const key of [parent(ALBUM, '88888888@lid'), parent('bad id!'), parent('abc'), { remote: jid, fromMe: false }]) {
    setup([{ ...photo, associationType: 'MEDIA_ALBUM', parentMsgKey: key }]);
    expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ album: null, hdOf: null }] });
  }
});
it('an HD copy row carries hdOf', async () => {
  for (const associationType of ['HD_IMAGE_DUAL_UPLOAD', 'HD_VIDEO_DUAL_UPLOAD', 'HEVC_VIDEO_DUAL_UPLOAD']) {
    setup([{ ...photo, associationType, parentMsgKey: parent('3A00000000000000BBB1') }]);
    expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({
      rows: [{ album: null, hdOf: '3A00000000000000BBB1' }],
    });
  }
});
it('UNKNOWN association stores nothing', async () => {
  for (const associationType of ['UNKNOWN', 'SOMETHING_NEW']) {
    setup([{ ...photo, associationType, parentMsgKey: parent(ALBUM) }]);
    expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({ rows: [{ album: null, hdOf: null }] });
  }
});
it('the album message itself stays skipped', async () => {
  setup([{ ...msg, type: 'album', body: undefined }]);
  expect(await readWaJs({ mode: 'messages', own, jid })).toMatchObject({
    rows: [{ skipped: true, media: null, text: null, album: null, hdOf: null }],
  });
});
it('the row shape refuses an album or HD key outside the message-id pattern', () => {
  const raw = {
    dataId: 'false_12345678@lid_ABCD',
    ts: 4,
    pre: null,
    text: null,
    evidence: 'empty-caption',
    deleted: false,
    edited: false,
    editTime: null,
    forwarded: false,
    skipped: false,
    pending: false,
    quoted: null,
    reactions: [],
    media: { type: 'image', mime: 'image/jpeg', filename: null, size: 10 },
  };
  expect(messageRowShape.safeParse({ ...raw, album: ALBUM, hdOf: null }).success).toBe(true);
  expect(messageRowShape.safeParse(raw).success).toBe(true);
  expect(messageRowShape.safeParse({ ...raw, album: 'bad id!' }).success).toBe(false);
  expect(messageRowShape.safeParse({ ...raw, hdOf: 'abc' }).success).toBe(false);
});
