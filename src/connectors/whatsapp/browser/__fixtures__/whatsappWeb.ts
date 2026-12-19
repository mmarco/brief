/**
 * Fixture pages of WhatsApp Web (add-browser-session-sources D10, tasks 9.3 to 9.7). One account's chats in memory,
 * served as a rendered page: the chat list, an open conversation, older messages on scroll, media as blob addresses,
 * and the composer. The page updates itself as WhatsApp Web does: it polls the fixture for a changed chat list.
 *
 * The page structure follows `WHATSAPP_WEB` (../shapes.ts) and the real page of 2026-12-06: the chat list is a grid of
 * rows without a chat id in the markup, and a message row's `data-id` is the bare message id. As on the real page, the
 * ids are React properties of the elements: the page's script puts `chatId` on each chat list row, `chat` on the open
 * message list and `msg` (key, time, type) on each message row. The fixture records which chats the page opened and
 * every external write, so tests can count them.
 *
 * The composer follows the real page of 2026-12-06 (the own "message yourself" chat): a text box in the footer, and
 * controls without `data-testid` whose SVG `<title>` names the icon. Send shows only while the box has text. A message
 * row shows its menu control only under the pointer; the menu holds the quick reactions and Reply. Attach, then
 * Document, opens the browser's file chooser, and the chosen file opens a preview with its own caption and Send. The
 * own chat is listed by its own id (`@lid`), which local storage holds as `WALid`.
 *
 * Media follows the real page of 2026-12-06: an image renders as `image-thumb` with an `<img>` whose address is a blob,
 * and media that is not on this device shows `media-state-download` and no blob. A document shows `document-thumb`
 * and no blob: its bytes come only from a download that the user starts.
 */
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import { prePlainText } from '../shapes';

export interface WaFixtureMessage {
  id: string;
  fromMe?: boolean;
  /** The sender's number (digits) in a group chat. */
  sender?: string;
  senderName?: string;
  /** Milliseconds. The page shows minutes. */
  at: number;
  text?: string;
  offscreen?: boolean;
  omitField?: boolean;
  kind?: 'text' | 'image' | 'document' | 'call' | 'poll' | 'location' | 'system';
  /** "This message was deleted" for everyone. */
  deleted?: boolean;
  edited?: boolean;
  forwarded?: boolean;
  quoted?: string;
  reactions?: Array<{ emoji: string; from: string }>;
  media?: { mime: string; filename?: string; bytes: Buffer; expired?: boolean };
  /** The write is on the way to WhatsApp (clock icon), not yet acknowledged. */
  pending?: boolean;
  /** The user starred the message in WhatsApp: the row's React property `msg.star`. */
  starred?: boolean;
  /** The bare id of the album message that this photo or video belongs to (`MEDIA_ALBUM`, messaging-polish D2). */
  album?: string;
  /** The bare id of the photo that this message is the HD copy of (`HD_IMAGE_DUAL_UPLOAD`). */
  hdOf?: string;
}

export interface WaFixtureChat {
  /** The JID as WhatsApp Web shows it, for example `15550002222@c.us` or `120363001@g.us`. */
  jid: string;
  name: string;
  messages: WaFixtureMessage[];
  /** The unread count that the chat list shows. */
  unread?: number;
  /** The user's own "message yourself" chat. */
  self?: boolean;
  /**
   * The chat's mute, as WhatsApp Web's chat model keeps it (`chat.mute.expiration`): Unix seconds, -1 for always, 0
   * (the default) for not muted. A muted chat's row also shows the muted icon.
   */
  muteExpiration?: number;
}

/**
 * A fault of 1 message row (make-source-imports-resilient 10.1). `no-time`: the row's `msg` has no time.
 * `no-participant`: a group message from another person has no participant. `unknown-reaction`: a reaction's sender
 * has a form that Brief does not know. `no-reaction-list`: the reaction bubble has no reaction list. `other-chat`: the
 * row's key names another chat. `no-key`: the row's key has another form, so the row has no usable id.
 */
export type WaFixtureMessageFault =
  'no-time' | 'no-participant' | 'unknown-reaction' | 'no-reaction-list' | 'other-chat' | 'no-key';

/** The chat that the key of an `other-chat` row names. */
export const WA_FIXTURE_OTHER_CHAT = '15559990000@c.us';

export interface WaFixtureSend {
  chat: string;
  text: string;
  quoted: string | null;
  mentions: string[];
  file: { name: string; size: number } | null;
}

export interface WhatsappWebFixture {
  route: FixtureRoute;
  chats: WaFixtureChat[];
  chat(jid: string): WaFixtureChat;
  add(jid: string, message: WaFixtureMessage): void;
  /** How many times the page opened each chat. */
  opened(): ReadonlyMap<string, number>;
  /** Every external send and upload, in order. */
  sends(): readonly WaFixtureSend[];
  reactions(): ReadonlyArray<{ chat: string; id: string; emoji: string }>;
  /** Media requests of the page, by message id. */
  mediaServed(): ReadonlyMap<string, number>;
  /** Requests to the phone for expired media, by message id. */
  rerequests(): readonly string[];
  /** The next writes behave this way: `drop` answers no acknowledgement (uncertain); `fail` refuses before dispatch. */
  nextWrite(mode: 'ok' | 'drop' | 'fail'): void;
  /** The next file upload fails after its text part was sent. */
  failNextUpload(): void;
  /** The chat list shows an unread count on the chat now, as when a message arrives. */
  markUnread(jid: string, count: number): void;
  /** The sender deletes the message for everyone. */
  revoke(jid: string, id: string): void;
  /** WhatsApp acknowledges every pending write: its clock icon goes. */
  acknowledge(): void;
  /** A chat appears in the chat list, as when someone writes first. */
  addChat(chat: WaFixtureChat): void;
  /** The user mutes a chat in WhatsApp (Unix seconds, -1 for always) or unmutes it (0). */
  mute(jid: string, expiration: number): void;
  /** The user stars or unstars a message in WhatsApp. */
  star(jid: string, id: string, starred: boolean): void;
  /** While on, each media download waits without an answer; off answers the waiting ones (task 17.8). */
  holdMedia(on: boolean): void;
  /** The row of 1 message has a fault until `heal` (make-source-imports-resilient 10.1). */
  breakMessage(jid: string, id: string, fault: WaFixtureMessageFault): void;
  /** The chat list row of the chat does not open its chat on a click until `heal`. */
  refuseOpen(jid: string): void;
  /** The chat list rows have another form until `heal`. */
  changeListForm(): void;
  /** Ends every fault of `breakMessage`, `refuseOpen` and `changeListForm`, and of the `deadRows` option. */
  heal(): void;
}

const MINUTE = 60_000;
/** How many of a chat's newest messages its chat model holds as loaded messages. */
const LOADED = 5;
/** A control's icon as the real page draws it: an SVG whose title names the icon. */
const icon = (name: string): string => `<svg viewBox="0 0 24 24"><title>${name}</title></svg>`;
const VOICE = `<button type="button" aria-label="Voice message">${icon('ic-mic')}</button>`;
const esc = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (body: string): FixtureReply => ({ type: 'text/html; charset=utf-8', body });
const json = (value: unknown): FixtureReply => ({ type: 'application/json', body: JSON.stringify(value) });

/** The own "message yourself" chat's id of the fixture account (`WALid`). */
export const WA_FIXTURE_OWN_LID = '100000000000001';

/** A default account: 2 direct chats, 1 group, a Channel and the status list. */
export function defaultWhatsappChats(now: number): WaFixtureChat[] {
  const at = (minutesAgo: number): number => Math.floor((now - minutesAgo * MINUTE) / MINUTE) * MINUTE;
  return [
    {
      jid: '15550002222@c.us',
      name: 'Ana',
      messages: [
        { id: 'ANA1', at: at(300), text: 'Dinner at 8?', senderName: 'Ana' },
        { id: 'ANA2', at: at(290), text: 'Yes, 8pm', fromMe: true, reactions: [{ emoji: '👍', from: '15550002222' }] },
        { id: 'ANA3', at: at(280), kind: 'call' },
        { id: 'ANA4', at: at(270), text: 'See you', senderName: 'Ana', quoted: 'ANA2' },
      ],
    },
    {
      jid: '120363001@g.us',
      name: 'Family',
      messages: [
        { id: 'FAM1', at: at(200), sender: '15550003333', senderName: 'Bo', text: 'Photos from Sunday' },
        {
          id: 'FAM2',
          at: at(190),
          sender: '15550003333',
          senderName: 'Bo',
          kind: 'image',
          text: 'The lake',
          media: { mime: 'image/png', bytes: Buffer.from('fixture-png-bytes') },
        },
        { id: 'FAM3', at: at(180), sender: '15550004444', senderName: 'Cy', kind: 'poll' },
      ],
    },
    {
      jid: '15550005555@c.us',
      name: 'Dee',
      messages: [{ id: 'DEE1', at: at(100), text: 'Call me', senderName: 'Dee' }],
    },
    { jid: '120363999@newsletter', name: 'News Channel', messages: [{ id: 'NEWS1', at: at(50), text: 'Headline' }] },
    { jid: 'status@broadcast', name: 'Status', messages: [{ id: 'ST1', at: at(40), text: 'Status update' }] },
  ];
}

/**
 * `count` direct chats with 1 message each, the newest first: chat `n` (from 1) has the number 15550010000 + `n` and
 * the message `NUM<n>`, `n` hours before `now`.
 */
export function numberedWhatsappChats(now: number, count: number): WaFixtureChat[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return {
      jid: `${15550010000 + n}@c.us`,
      name: `Person ${n}`,
      messages: [
        {
          id: `NUM${n}`,
          at: Math.floor((now - n * 60 * MINUTE) / MINUTE) * MINUTE,
          text: `Hello ${n}`,
          senderName: `Person ${n}`,
        },
      ],
    };
  });
}

/** The own "message yourself" chat as the real page lists it: by the page's own id (`WALid`), not by the number. */
export function ownWhatsappChat(now: number): WaFixtureChat {
  return {
    jid: `${WA_FIXTURE_OWN_LID}@lid`,
    name: 'You',
    self: true,
    messages: [
      { id: 'SELF1', at: Math.floor((now - 500 * MINUTE) / MINUTE) * MINUTE, text: 'Note to self', fromMe: true },
    ],
  };
}

export function createWhatsappWebFixture(o: {
  /** The paired number (digits), or null while the session is not paired. */
  number: () => string | null;
  chats?: WaFixtureChat[];
  now?: number;
  /** Messages the page renders when a chat opens; older ones load on scroll. */
  pageSize?: number;
  /** The own display name in `data-pre-plain-text`. */
  ownName?: string;
  /** Chats whose chat list row does not open its chat on a click (the real page refused a click). */
  deadRows?: readonly string[];
}): WhatsappWebFixture {
  const now = o.now ?? Date.now();
  const chats = o.chats ?? defaultWhatsappChats(now);
  const pageSize = o.pageSize ?? 30;
  const ownName = o.ownName ?? 'You';
  const opened = new Map<string, number>();
  const media = new Map<string, number>();
  const rerequested: string[] = [];
  const sends: WaFixtureSend[] = [];
  const reactionsSent: Array<{ chat: string; id: string; emoji: string }> = [];
  let version = 1;
  let writeMode: 'ok' | 'drop' | 'fail' = 'ok';
  let failUpload = false;
  let nextId = 1;
  /** The faults of make-source-imports-resilient 10.1: rows by `<chat>\n<message id>`, dead rows, a changed list. */
  const messageFaults = new Map<string, WaFixtureMessageFault>();
  const dead = new Set(o.deadRows ?? []);
  let listChanged = false;

  const chat = (jid: string): WaFixtureChat => {
    const found = chats.find((c) => c.jid === jid);
    if (!found) throw new Error(`no fixture chat ${jid}`);
    return found;
  };
  const sorted = (): WaFixtureChat[] =>
    [...chats].sort((a, b) => (b.messages.at(-1)?.at ?? 0) - (a.messages.at(-1)?.at ?? 0));
  const time = (at: number): string => {
    const d = new Date(at);
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  /** The chat list as the real page renders it: a grid of rows; the chat id is a React property of the row's cell. */
  const listHtml = (): string =>
    `<div role="grid" aria-label="Chat list" aria-rowcount="${chats.length}">${sorted()
      .map((c) => {
        const last = c.messages.at(-1);
        const preview = last ? (last.deleted ? 'This message was deleted' : (last.text ?? last.kind ?? '')) : '';
        const cell = listChanged ? 'cell-frame-v2' : c.self ? 'message-yourself-row' : 'cell-frame-container';
        const refused = dead.has(c.jid) ? ' data-fixture-dead="1"' : '';
        const you = c.self ? '<span data-testid="you-label">(You)</span>' : '';
        const unread = c.unread ? `<span data-testid="icon-unread-count">${c.unread}</span>` : '';
        const expiration = c.muteExpiration ?? 0;
        const muted =
          expiration === -1 || expiration * 1000 > Date.now()
            ? '<span data-testid="mute-notifications-refreshed" data-icon="muted"></span>'
            : '';
        // WhatsApp Web's chat model holds the chat's loaded messages without the chat being opened: the last few.
        const loaded = c.messages.slice(-LOADED).map((m) => ({ fromMe: !!m.fromMe, id: m.id, star: !!m.starred }));
        return `<div role="row"><div tabindex="-1"><div data-testid="${cell}" role="button" tabindex="0" data-fixture-chat="${esc(c.jid)}" data-fixture-mute="${expiration}" data-fixture-msgs="${esc(JSON.stringify(loaded))}"${refused}><div data-testid="cell-frame-title"><span dir="auto" title="${esc(c.name)}">${esc(c.name)}</span>${you}</div><div data-testid="cell-frame-primary-detail"><span data-testid="chat-list-timestamp">${last ? time(last.at) : ''}</span></div><div data-testid="cell-frame-secondary"><span data-testid="last-msg-status"><span title="${esc(preview)}">${esc(preview)}</span></span>${muted}${unread}</div></div></div></div>`;
      })
      .join('')}</div>`;

  /** WhatsApp's message type of a fixture message. */
  const typeOf = (m: WaFixtureMessage): string =>
    m.deleted
      ? 'revoked'
      : (({ call: 'call_log', poll: 'poll_creation', location: 'location', system: 'e2e_notification' } as const)[
          m.kind as 'call'
        ] ?? (m.kind === 'image' || m.kind === 'document' ? m.kind : 'chat'));

  const rowHtml = (c: WaFixtureChat, m: WaFixtureMessage): string => {
    const group = c.jid.endsWith('@g.us');
    const fault = messageFaults.get(`${c.jid}\n${m.id}`);
    const participant = group && !m.fromMe && m.sender && fault !== 'no-participant' ? `_${m.sender}@c.us` : '';
    // The real page's `data-id` is the bare id; the key, time and type are the row's React property `msg`.
    const msg = {
      fromMe: !!m.fromMe,
      remote: fault === 'other-chat' ? WA_FIXTURE_OTHER_CHAT : fault === 'no-key' ? 'no-chat' : c.jid,
      id: m.id,
      participant: participant ? participant.slice(1) : null,
      ...(fault === 'no-time' ? {} : { t: Math.floor(m.at / 1000) }),
      type: typeOf(m),
      ...(m.omitField ? {} : m.media ? { body: 'encoded-preview', caption: m.text } : { body: m.text }),
      ...(m.quoted ? { quotedStanzaID: m.quoted } : {}),
      ...(m.forwarded ? { isForwarded: true } : {}),
      ...(m.fromMe ? { ack: m.pending ? 0 : 2 } : {}),
      star: !!m.starred,
      ...(m.media
        ? {
            mimetype: m.media.mime,
            size: m.media.bytes.length,
            ...(m.media.filename ? { filename: m.media.filename } : {}),
          }
        : {}),
    };
    const name = m.fromMe ? ownName : (m.senderName ?? c.name);
    let inner: string;
    if (m.kind === 'call') inner = '<div data-testid="call-log">Missed voice call</div>';
    else if (m.kind === 'poll') inner = '<div data-testid="poll">Poll</div>';
    else if (m.kind === 'location') inner = '<div data-testid="location">Location</div>';
    else if (m.kind === 'system') inner = '<div data-testid="system-message">Messages are end-to-end encrypted</div>';
    else if (m.deleted) inner = '<span data-icon="recalled"></span><span>This message was deleted</span>';
    else {
      const parts: string[] = [];
      if (m.forwarded) parts.push('<span data-icon="forwarded"></span>');
      // As on the real page, the quoted block is inside the text part, with the quoted message's own text first.
      if (m.quoted) {
        const q = c.messages.find((x) => x.id === m.quoted);
        parts.push(
          `<div data-testid="quoted-message"><span class="selectable-text" data-testid="selectable-text">${esc(q?.text ?? 'Quoted')}</span></div>`,
        );
      }
      if (m.kind === 'image' && m.media)
        parts.push(
          `<div data-testid="image-thumb"><div data-testid="media-url-provider"><img data-fixture-media="${esc(m.id)}" alt=""></div></div>`,
        );
      if (m.kind === 'document' && m.media)
        parts.push(
          `<div data-testid="document-thumb"><div data-testid="document-thumb-details"><span data-testid="type">${esc(m.media.mime)}</span></div></div>`,
        );
      parts.push(`<span class="selectable-text">${esc(m.text ?? '')}</span>`);
      if (m.edited) parts.push('<span data-testid="msg-edited">Edited</span>');
      inner = m.offscreen
        ? ''
        : `<div class="copyable-text" data-pre-plain-text="${esc(prePlainText(m.at, name))}">${parts.join('')}</div>`;
    }
    // As on the real page: the bubble shows the emoji; the senders are its React property `reactionArrayEmojis`.
    // A reaction fault needs a reaction: a message without one gets 1 for the fault.
    const reactionFault = fault === 'unknown-reaction' || fault === 'no-reaction-list';
    const given = m.reactions?.length || !reactionFault ? (m.reactions ?? []) : [{ emoji: '👍', from: '15550009999' }];
    // An unknown sender form: a JID of a kind that no person has.
    const domain = fault === 'unknown-reaction' ? 'newsletter' : 'c.us';
    const reactionList = [...new Set(given.map((r) => r.emoji))].map((emoji) => ({
      reactionAggregate: emoji,
      senders: given
        .filter((r) => r.emoji === emoji)
        .map((r) => ({ reactionText: r.emoji, senderUserJid: r.from === 'me' ? 'me' : `${r.from}@${domain}` })),
    }));
    // A bubble with no reaction list: the page's script gives it no React property.
    const list = fault === 'no-reaction-list' ? '' : ` data-fixture-reactions="${esc(JSON.stringify(reactionList))}"`;
    const reactions = reactionList.length
      ? `<button data-testid="reaction-bubble"${list}>${reactionList
          .map((r) => `<span data-testid="reaction-bubble-item">${esc(r.reactionAggregate)}</span>`)
          .join('')}</button>`
      : '';
    const status = m.fromMe ? `<span data-icon="${m.pending ? 'msg-time' : 'msg-dblcheck'}"></span>` : '';
    // As on the real page, the menu control appears only under the pointer (the page's script adds it).
    return `<div role="row"><div data-id="${esc(m.id)}" data-testid="conv-msg-${esc(m.id)}" data-fixture-msg="${esc(JSON.stringify(msg))}">${inner}${reactions}${status}</div></div>`;
  };

  const startHtml = '<div data-testid="chat-history-start">Messages and calls are end-to-end encrypted</div>';
  const mainHtml = (c: WaFixtureChat): string => {
    const shown = c.messages.slice(-pageSize);
    const start = shown.length === c.messages.length ? startHtml : '';
    return `<div id="main" data-chat="${esc(c.jid)}"><header data-testid="conversation-header"><div data-testid="conversation-info-header"><div data-testid="conversation-info-header-chat-title-name"><span data-testid="conversation-info-header-chat-title" dir="auto">${esc(c.name)}</span></div></div></header><div data-testid="conversation-panel-messages" data-fixture-open-chat="${esc(c.jid)}" tabindex="-1" style="overflow-y:auto;height:300px">${start}${shown.map((m) => rowHtml(c, m)).join('')}</div><footer><div data-testid="compose-box"><button type="button" aria-label="Attach">${icon('ic-add')}</button><div contenteditable="true" role="textbox" data-testid="conversation-compose-box-input" data-lexical-editor="true" aria-label="Type to Fixture"></div><span data-fixture-send-slot>${VOICE}</span></div><div data-testid="mention-list" hidden></div></footer></div>`;
  };

  const appPage = (number: string): string => `<!doctype html><title>WhatsApp</title>
<script>localStorage.setItem('last-wid-md', ${JSON.stringify(JSON.stringify(`${number}:1@c.us`))});localStorage.setItem('WALid', ${JSON.stringify(JSON.stringify(`${WA_FIXTURE_OWN_LID}:1@lid`))});</script>
<div id="app"><div id="side"><div id="pane-side" data-version="${version}">${listHtml()}</div></div><div id="main-slot"></div></div>
<script type="application/json" id="fixture-models">${JSON.stringify({ chats, number }).replaceAll('<', '\\u003c')}</script>
<script src="/__fixture/wa/app.js"></script>`;

  /** The media downloads wait for this while `holdMedia(true)` is on. */
  let mediaHold: { promise: Promise<void>; release: () => void } | null = null;

  const route: FixtureRoute = (request) => {
    if (request.provider !== 'whatsapp' || request.app !== 'web') return undefined;
    const number = o.number();
    const url = new URL(request.path, 'http://fixture.invalid');
    const path = url.pathname;
    if (path === '/__fixture/wa/app.js') return { type: 'text/javascript; charset=utf-8', body: APP_JS };
    // The sign-in fixture answers a session that is not paired.
    if (!number) return undefined;
    if (request.method === 'GET' && path === '/') return html(appPage(number));
    if (path === '/__fixture/wa/models') return json({ chats, number });
    if (path === '/__fixture/wa/list') return json({ version, html: listHtml() });
    const jid = url.searchParams.get('jid') ?? '';
    if (path === '/__fixture/wa/open') {
      const c = chats.find((x) => x.jid === jid);
      if (!c) return { status: 404, body: '' };
      // A live update of the open chat is not an open by Brief.
      if (url.searchParams.get('refresh') !== '1') opened.set(jid, (opened.get(jid) ?? 0) + 1);
      return html(mainHtml(c));
    }
    if (path === '/__fixture/wa/older') {
      const c = chats.find((x) => x.jid === jid);
      if (!c) return { status: 404, body: '' };
      const before = c.messages.findIndex((m) => m.id === url.searchParams.get('before'));
      const from = Math.max(0, before - pageSize);
      const rows = before > 0 ? c.messages.slice(from, before) : [];
      return json({
        html: `${from === 0 ? startHtml : ''}${rows.map((m) => rowHtml(c, m)).join('')}`,
        start: from === 0,
      });
    }
    if (path === '/__fixture/wa/media') {
      const id = url.searchParams.get('id') ?? '';
      const m = chats.flatMap((c) => c.messages).find((x) => x.id === id);
      media.set(id, (media.get(id) ?? 0) + 1);
      const answer = (): FixtureReply =>
        !m?.media || m.media.expired ? { status: 404, body: '' } : { type: m.media.mime, body: m.media.bytes };
      return mediaHold ? mediaHold.promise.then(answer) : answer();
    }
    if (path === '/__fixture/wa/rerequest' && request.method === 'POST') {
      const id = url.searchParams.get('id') ?? '';
      const m = chats.flatMap((c) => c.messages).find((x) => x.id === id);
      rerequested.push(id);
      if (m?.media) m.media.expired = false;
      return json({ ok: !!m?.media });
    }
    if (path === '/__fixture/wa/send' && request.method === 'POST') {
      const body = JSON.parse(request.body || '{}') as {
        jid: string;
        key?: string;
        text: string;
        quoted?: string | null;
        mentions?: string[];
        file?: { name: string; size: number; type: string } | null;
      };
      const c = chats.find((x) => x.jid === body.jid);
      if (!c || writeMode === 'fail') {
        writeMode = 'ok';
        return { status: 500, body: '' };
      }
      const id = body.key ?? `3EB0BRIEF${String(nextId++).padStart(4, '0')}`;
      const at = Math.floor(Date.now() / MINUTE) * MINUTE;
      const drop = writeMode === 'drop';
      writeMode = 'ok';
      if (body.file && failUpload) {
        failUpload = false;
        // The caption went out, the file did not.
        sends.push({
          chat: c.jid,
          text: body.text,
          quoted: body.quoted ?? null,
          mentions: body.mentions ?? [],
          file: null,
        });
        c.messages.push({ id, at, fromMe: true, text: body.text });
        version++;
        return json({ id, partial: true });
      }
      sends.push({
        chat: c.jid,
        text: body.text,
        quoted: body.quoted ?? null,
        mentions: body.mentions ?? [],
        file: body.file ? { name: body.file.name, size: body.file.size } : null,
      });
      c.messages.push({
        id,
        at,
        fromMe: true,
        text: body.text,
        ...(body.quoted ? { quoted: body.quoted } : {}),
        ...(body.file
          ? {
              kind: 'document' as const,
              media: {
                mime: body.file.type || 'application/octet-stream',
                filename: body.file.name,
                bytes: Buffer.alloc(body.file.size),
              },
            }
          : {}),
        ...(drop ? { pending: true } : {}),
      });
      version++;
      return json({ id });
    }
    if (path === '/__fixture/wa/react' && request.method === 'POST') {
      const body = JSON.parse(request.body || '{}') as { jid: string; id: string; emoji: string };
      const c = chats.find((x) => x.jid === body.jid);
      const m = c?.messages.find((x) => x.id === body.id);
      if (!c || !m || writeMode === 'fail') {
        writeMode = 'ok';
        return { status: 500, body: '' };
      }
      const drop = writeMode === 'drop';
      writeMode = 'ok';
      reactionsSent.push({ chat: c.jid, id: m.id, emoji: body.emoji });
      if (drop) return json({ ok: true });
      const others = (m.reactions ?? []).filter((r) => r.from !== 'me');
      const mine = (m.reactions ?? []).find((r) => r.from === 'me');
      m.reactions =
        mine?.emoji === body.emoji || body.emoji === '' ? others : [...others, { emoji: body.emoji, from: 'me' }];
      version++;
      return json({ ok: true });
    }
    return undefined;
  };

  return {
    route,
    chats,
    chat,
    add: (jid, message) => {
      chat(jid).messages.push(message);
      version++;
    },
    opened: () => opened,
    sends: () => sends,
    reactions: () => reactionsSent,
    mediaServed: () => media,
    rerequests: () => rerequested,
    nextWrite: (mode) => void (writeMode = mode),
    failNextUpload: () => void (failUpload = true),
    markUnread: (jid, count) => {
      chat(jid).unread = count;
      version++;
    },
    revoke: (jid, id) => {
      const m = chat(jid).messages.find((x) => x.id === id);
      if (!m) throw new Error(`no fixture message ${id}`);
      m.deleted = true;
      version++;
    },
    acknowledge: () => {
      for (const m of chats.flatMap((c) => c.messages)) delete m.pending;
      version++;
    },
    addChat: (c) => {
      chats.push(c);
      version++;
    },
    mute: (jid, expiration) => {
      chat(jid).muteExpiration = expiration;
      version++;
    },
    star: (jid, id, starred) => {
      const m = chat(jid).messages.find((x) => x.id === id);
      if (!m) throw new Error(`no fixture message ${id}`);
      m.starred = starred;
      version++;
    },
    holdMedia: (on) => {
      if (on && !mediaHold) {
        let release = (): void => {};
        const promise = new Promise<void>((resolve) => (release = resolve));
        mediaHold = { promise, release };
      } else if (!on && mediaHold) {
        mediaHold.release();
        mediaHold = null;
      }
    },
    breakMessage: (jid, id, fault) => {
      if (!chat(jid).messages.some((m) => m.id === id)) throw new Error(`no fixture message ${id}`);
      messageFaults.set(`${jid}\n${id}`, fault);
      version++;
    },
    refuseOpen: (jid) => {
      chat(jid);
      dead.add(jid);
      version++;
    },
    changeListForm: () => {
      listChanged = true;
      version++;
    },
    heal: () => {
      messageFaults.clear();
      dead.clear();
      listChanged = false;
      version++;
    },
  };
}

/**
 * The page's own script: it keeps the chat list current, opens a chat on a click, loads older messages when the
 * message list is scrolled to its top, turns media into blob addresses, and runs the composer. Brief reads what it
 * renders and acts only through clicks, typing and file choice, as a user does.
 */
const APP_JS = String.raw`
// The synthetic page owns its own WA-JS stores. Keep updates on the fixture server
// so separate history, send and reaction pages can read the same account.
(async () => {
  const read = async () => (await fetch('/__fixture/wa/models')).json();
  const initial = JSON.parse(document.getElementById('fixture-models').textContent);
  let chats = initial.chats;
  const post = async (path, body) => {
    const response = await fetch('/__fixture/wa/' + path, {method:'POST',body:JSON.stringify(body)});
    if (!response.ok) throw Error('fixture');
    chats = (await read()).chats;
    return response.json();
  };
  const serial = value => ({_serialized:value, toString:()=>value});
  const messages = c => c.messages.map(m => {
    const participant = m.sender && (m.sender+'@c.us');
    const key = [!!m.fromMe,c.jid,m.id, ...(participant?[participant]:[])].join('_');
    return {id:{...serial(key),id:m.id,fromMe:!!m.fromMe,remote:c.jid,participant},
      t:Math.floor(m.at/1000),type:!m.kind||m.kind==='text'?'chat':m.kind,
      body:m.text,caption:m.text,quotedStanzaID:m.quoted,senderObj:{name:m.senderName},
      ack:m.pending?0:1,hasReaction:!!m.reactions?.length,reactions:m.reactions??[],
      mimetype:m.media?.mime,filename:m.media?.filename,size:m.media?.bytes?.data?.length,
      associationType:m.album?'MEDIA_ALBUM':m.hdOf?'HD_IMAGE_DUAL_UPLOAD':undefined,
      parentMsgKey:m.album||m.hdOf?{fromMe:!!m.fromMe,remote:c.jid,id:m.album||m.hdOf,participant}:undefined};
  });
  const list = () => chats.map(c => ({id:serial(c.jid), name:c.name, unreadCount:c.unread??0,
    t:messages(c).at(-1)?.t,lastReceivedKey:messages(c).at(-1)?.id,
    msgs:{getModelsArray:()=>messages(c)}}));
  const find = key => chats.flatMap(messages).find(m=>String(m.id)===key);
  globalThis.WPP = {
    leases:new Map(),conn:{getMyUserWid:()=>({user:initial.number}), getMyUserLid:()=>'100000000000001@lid'},
    contact:{queryExists:async jid=>({wid:serial(jid)})},
    whatsapp:{ChatStore:{getModelsArray:list},ContactStore:{getModelsArray:()=>[]},MsgStore:{on(){},off(){}}},
    chat:{
      get:jid=>list().find(c=>String(c.id)===jid),
      getMessages:async (jid,args)=>{
        chats=(await read()).chats;
        const rows=messages(chats.find(c=>c.jid===jid));
        const end=args.id?rows.findIndex(m=>String(m.id)===args.id):rows.length;
        return rows.slice(Math.max(0,end-args.count),end);
      },
      getMessageById:async key=>find(key),
      generateMessageID:async jid=>serial('true_'+jid+'_'+crypto.randomUUID().replaceAll('-','').toUpperCase()),
      sendTextMessage:async (jid,text,o)=>{
        await post('send',{jid,text,key:o.messageId.split('_')[2]});
        return {id:o.messageId,ack:find(o.messageId)?.ack};
      },
      sendReactionToMessage:async (key,emoji)=>{
        const row=find(key);
        await post('react',{jid:row.id.remote,id:row.id.id,emoji:emoji||''});
      },
      getReactions:async key=>{
        const rs=find(key)?.reactions??[];
        const mine=rs.find(r=>r.from==='me');
        return {reactions:[{senders:rs.filter(r=>r.from!=='me').map(r=>({reactionText:r.emoji,sender:r.from+'@c.us'}))}],
          reactionByMe:mine&&{reactionText:mine.emoji}};
      },
      downloadMedia:async key=>(await fetch('/__fixture/wa/media?id='+encodeURIComponent(find(key).id.id))).blob(),
    }
  };
})();

(() => {
  const side = document.getElementById('pane-side');
  const slot = document.getElementById('main-slot');
  let open = null;
  // As on the real page, the ids are React properties of the rendered elements, not markup.
  const FIBER = '__reactFiber$fixture';
  const icon = (name) => '<svg viewBox="0 0 24 24"><title>' + name + '</title></svg>';
  function hydrate(root) {
    for (const el of root.querySelectorAll('[data-fixture-chat]')) {
      // As on WhatsApp Web, a parent of the row's cell holds the chat model, whose mute has its expiration.
      const id = { _serialized: el.dataset.fixtureChat };
      // The chat model also holds its loaded messages (msgs._models), each with its key and its star.
      const mute = el.dataset.fixtureMute;
      const loaded = el.dataset.fixtureMsgs;
      const chat = mute === undefined ? null : { id, mute: { expiration: Number(mute) } };
      if (chat && loaded !== undefined)
        chat.msgs = { _models: JSON.parse(loaded).map((m) => ({ id: { fromMe: m.fromMe, remote: id, id: m.id }, star: m.star })) };
      el[FIBER] = { memoizedProps: { chatId: id }, return: chat ? { memoizedProps: { chat }, return: null } : null };
      el.removeAttribute('data-fixture-chat');
      el.removeAttribute('data-fixture-mute');
      el.removeAttribute('data-fixture-msgs');
    }
    for (const el of root.querySelectorAll('[data-fixture-open-chat]')) {
      el[FIBER] = { memoizedProps: { chat: { id: { _serialized: el.dataset.fixtureOpenChat } } }, return: null };
      el.removeAttribute('data-fixture-open-chat');
    }
    for (const el of root.querySelectorAll('[data-fixture-reactions]')) {
      const list = JSON.parse(el.dataset.fixtureReactions).map((g) => {
        const senders = g.senders.map((x, i) => ({ ...x, msgKey: 'R' + i }));
        return { reactionAggregate: g.reactionAggregate, reactionByMe: senders.find((x) => x.senderUserJid === 'me') || null, reactionSenders: senders };
      });
      el[FIBER] = { memoizedProps: { reactionArrayEmojis: list }, return: null };
      el.removeAttribute('data-fixture-reactions');
    }
    for (const el of root.querySelectorAll('[data-fixture-msg]')) {
      const m = JSON.parse(el.dataset.fixtureMsg);
      const { fromMe, remote, id, participant, ...fields } = m;
      el[FIBER] = { memoizedProps: { msg: { id: { fromMe, remote, id, participant: participant || undefined }, caption: undefined, ...fields } }, return: null };
      el.removeAttribute('data-fixture-msg');
    }
  }
  const chatOf = (el) => el && el[FIBER] ? el[FIBER].memoizedProps.chatId._serialized : null;
  const msgOf = (el) => el && el[FIBER] ? el[FIBER].memoizedProps.msg : null;
  hydrate(document);
  async function refreshList() {
    try {
      const r = await fetch('/__fixture/wa/list');
      // As on the real page, a session that the phone ended goes back to the pairing page.
      if (!(r.headers.get('content-type') || '').includes('json')) return location.reload();
      const j = await r.json();
      if (String(j.version) !== side.dataset.version) {
        side.innerHTML = j.html;
        hydrate(side);
        side.dataset.version = String(j.version);
        if (open) await openChat(open, true);
      }
    } catch {}
  }
  setInterval(refreshList, 250);
  async function loadMedia(root) {
    for (const el of root.querySelectorAll('[data-fixture-media]:not([data-loaded])')) {
      el.dataset.loaded = '1';
      try {
        const r = await fetch('/__fixture/wa/media?id=' + encodeURIComponent(el.dataset.fixtureMedia));
        // As on the real page: media that is not on this device shows a download state and no blob.
        if (!r.ok) { el.insertAdjacentHTML('afterend', '<div data-testid="media-state-download"></div><button data-testid="media-rerequest" data-for="' + el.dataset.fixtureMedia + '">Download</button>'); continue; }
        el.src = URL.createObjectURL(await r.blob());
      } catch {}
    }
  }
  async function openChat(jid, keepScroll) {
    const r = await fetch('/__fixture/wa/open?jid=' + encodeURIComponent(jid) + (keepScroll ? '&refresh=1' : ''));
    if (!r.ok) return;
    slot.innerHTML = await r.text();
    hydrate(slot);
    open = jid;
    const list = slot.querySelector('[data-testid="conversation-panel-messages"]');
    if (!keepScroll) list.scrollTop = list.scrollHeight;
    list.addEventListener('scroll', onScroll);
    loadMedia(slot);
  }
  let loadingOlder = false;
  async function onScroll(e) {
    const list = e.currentTarget;
    if (list.scrollTop > 0 || loadingOlder || list.querySelector('[data-testid="chat-history-start"]')) return;
    const first = list.querySelector('[data-id]');
    if (!first) return;
    loadingOlder = true;
    try {
      const id = first.getAttribute('data-id');
      const r = await fetch('/__fixture/wa/older?jid=' + encodeURIComponent(open) + '&before=' + encodeURIComponent(id));
      const j = await r.json();
      list.insertAdjacentHTML('afterbegin', j.html);
      hydrate(list);
      loadMedia(list);
    } finally { loadingOlder = false; }
  }
  side.addEventListener('click', (e) => {
    const cell = e.target.closest('[data-testid="cell-frame-container"], [data-testid="message-yourself-row"]');
    if (cell && chatOf(cell) && !cell.dataset.fixtureDead) openChat(chatOf(cell), false);
  });
  slot.addEventListener('click', async (e) => {
    const t = e.target;
    const re = t.closest('[data-testid="media-rerequest"]');
    if (re) {
      await fetch('/__fixture/wa/rerequest?id=' + encodeURIComponent(re.dataset.for), { method: 'POST' });
      const el = slot.querySelector('[data-fixture-media="' + re.dataset.for + '"]');
      re.parentElement?.querySelector('[data-testid="media-state-download"]')?.remove();
      re.remove();
      if (el) { delete el.dataset.loaded; loadMedia(slot); }
      return;
    }
    const pick = t.closest('[data-testid="mention-list"] [data-jid]');
    if (pick) {
      const box = slot.querySelector('[data-testid="conversation-compose-box-input"]');
      const last = box.lastChild;
      if (last && last.nodeType === 3) { const at = last.textContent.lastIndexOf('@'); if (at >= 0) last.textContent = last.textContent.slice(0, at); }
      box.insertAdjacentHTML('beforeend', '<span data-mention-jid="' + pick.dataset.jid + '">@' + pick.textContent + '</span>&nbsp;');
      const range = document.createRange();
      range.selectNodeContents(box);
      range.collapse(false);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      pick.closest('[data-testid="mention-list"]').hidden = true;
      return;
    }
    const hover = t.closest('[data-testid="icon-down-context"]');
    if (hover) {
      closeMenus();
      const row = hover.closest('[role="row"]');
      const id = row.querySelector('[data-id]').getAttribute('data-id');
      // The quick reactions: the emoji is an image's alt text; aria-pressed marks the user's own one.
      const bubble = row.querySelector('[data-testid="reaction-bubble"]');
      const groups = bubble && bubble[FIBER] ? bubble[FIBER].memoizedProps.reactionArrayEmojis : [];
      const mine = (groups.find((g) => g.reactionByMe) || {}).reactionAggregate || '';
      const quick = ['👍', '❤️', '😂', '😮', '😢', '🙏'].map((x) => '<button type="button" aria-pressed="' + (x === mine) + '" data-fixture-react="' + id + '"><img alt="' + x + '"></button>').join('');
      document.body.insertAdjacentHTML('beforeend', '<div data-fixture-menu role="application"><div role="menu">' + quick + '<button type="button" aria-label="React to message">' + icon('ic-add') + '</button></div><div role="menu"><button type="button" role="menuitem" aria-label="Reply" data-fixture-reply="' + id + '">' + icon('ic-reply') + '<span>Reply</span></button><button type="button" role="menuitem" aria-label="React">' + icon('ic-mood') + '<span>React</span></button><button type="button" role="menuitem" aria-label="Delete">' + icon('ic-delete') + '<span>Delete</span></button></div></div>');
      return;
    }
    if (t.closest('button') && iconOf(t.closest('button')) === 'ic-add' && t.closest('footer')) {
      closeMenus();
      document.body.insertAdjacentHTML('beforeend', '<div data-fixture-menu role="application"><div role="menu"><button type="button" role="menuitem" aria-label="Document" data-fixture-document>' + icon('ic-description-filled') + '<span>Document</span></button><button type="button" role="menuitem" aria-label="Photos &amp; videos">' + icon('ic-filter-filled') + '<span>Photos &amp; videos</span></button></div></div>');
      return;
    }
    if (t.closest('button') && iconOf(t.closest('button')) === 'ic-send-filled' && t.closest('footer')) {
      const box = slot.querySelector('[data-testid="conversation-compose-box-input"]');
      const mentions = [...box.querySelectorAll('[data-mention-jid]')].map((m) => m.dataset.mentionJid);
      const text = box.innerText.replace(/ /g, ' ').trim();
      if (!text) return;
      const quoted = quotedId();
      box.textContent = '';
      sendSlot();
      removeQuote();
      await fetch('/__fixture/wa/send', { method: 'POST', body: JSON.stringify({ jid: open, text, quoted, mentions, file: null }) });
    }
  });
  function iconOf(el) {
    const title = el && el.querySelector('svg title');
    return title ? title.textContent : null;
  }
  function closeMenus() {
    document.querySelectorAll('[data-fixture-menu]').forEach((m) => m.remove());
  }
  function quotedId() {
    const bar = slot.querySelector('footer [data-testid="quoted-message"]');
    return bar && bar[FIBER] ? bar[FIBER].memoizedProps.msg.id.id : null;
  }
  function removeQuote() {
    const panel = slot.querySelector('footer [data-testid="popup_panel"]');
    if (panel) panel.remove();
  }
  // As on the real page: Send replaces the voice button while the box holds text.
  function sendSlot() {
    const box = slot.querySelector('[data-testid="conversation-compose-box-input"]');
    const place = slot.querySelector('[data-fixture-send-slot]');
    if (!box || !place) return;
    const want = box.innerText.trim() ? 'send' : 'voice';
    if (place.dataset.shows === want) return;
    place.dataset.shows = want;
    place.innerHTML = want === 'send' ? '<button type="button" aria-label="Send">' + icon('ic-send-filled') + '</button>' : '<button type="button" aria-label="Voice message">' + icon('ic-mic') + '</button>';
  }
  // The real page shows a row's menu control only under the pointer.
  slot.addEventListener('mouseover', (e) => {
    const row = e.target.closest('[data-testid="conversation-panel-messages"] [role="row"]');
    if (!row || row.querySelector('[data-testid="icon-down-context"]')) return;
    slot.querySelectorAll('[data-testid="icon-down-context"]').forEach((x) => x.remove());
    if (!row.querySelector('[data-id]')) return;
    row.querySelector('[data-id]').insertAdjacentHTML('beforeend', '<div data-testid="icon-down-context" role="button" aria-label="Context menu" tabindex="0"><span>Menu</span></div>');
  });
  let preview = null;
  document.body.addEventListener('click', async (e) => {
    const t = e.target;
    const react = t.closest('[data-fixture-react]');
    if (react) {
      const id = react.dataset.fixtureReact;
      closeMenus();
      await fetch('/__fixture/wa/react', { method: 'POST', body: JSON.stringify({ jid: open, id, emoji: react.querySelector('img').getAttribute('alt') }) });
      return;
    }
    const reply = t.closest('[data-fixture-reply]');
    if (reply) {
      const id = reply.dataset.fixtureReply;
      closeMenus();
      removeQuote();
      slot.querySelector('footer').insertAdjacentHTML('afterbegin', '<div data-testid="popup_panel"><div data-testid="quoted-message"><span data-testid="selectable-text">Quoted</span></div><button type="button" aria-label="Cancel">' + icon('ic-close') + '</button></div>');
      const bar = slot.querySelector('footer [data-testid="quoted-message"]');
      bar[FIBER] = { memoizedProps: { msg: { id: { id } } }, return: null };
      return;
    }
    if (t.closest('[data-fixture-document]')) {
      closeMenus();
      // The real page opens the browser's file chooser: a file input that the page clicks.
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = '*';
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (!file) return;
        preview = file;
        document.body.insertAdjacentHTML('beforeend', '<div data-fixture-preview><div role="button" aria-label="Close">' + icon('ic-close') + '</div><div data-testid="media-caption-input-container" role="textbox" contenteditable="true" data-lexical-editor="true"></div><div data-testid="media-editor-attachment-thumb" role="tab" aria-label="' + file.name.replace(/[&<>"]/g, '') + ' 1 of 1"></div><div role="button" aria-label="Send 1 file">' + icon('ic-send-filled') + '</div></div>');
      });
      document.body.appendChild(input);
      input.click();
      return;
    }
    const mediaSend = t.closest('[data-fixture-preview] [role="button"]');
    if (mediaSend && iconOf(mediaSend) === 'ic-send-filled' && preview) {
      const box = document.querySelector('[data-testid="media-caption-input-container"]');
      const text = box.innerText.replace(/ /g, ' ').trim();
      const file = preview;
      const quoted = quotedId();
      preview = null;
      document.querySelector('[data-fixture-preview]').remove();
      removeQuote();
      await fetch('/__fixture/wa/send', { method: 'POST', body: JSON.stringify({ jid: open, text, quoted, mentions: [], file: { name: file.name, size: file.size, type: file.type } }) });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('[data-fixture-menu]')) closeMenus();
    else removeQuote();
  });
  slot.addEventListener('input', (e) => {
    const box = e.target.closest('[data-testid="conversation-compose-box-input"]');
    if (!box) return;
    sendSlot();
    const list = slot.querySelector('[data-testid="mention-list"]');
    const tail = box.lastChild && box.lastChild.nodeType === 3 ? box.lastChild.textContent : '';
    const m = /@([^@\s]*)$/.exec(tail);
    if (!m || !open || !open.endsWith('@g.us')) { list.hidden = true; return; }
    list.hidden = false;
    list.innerHTML = [...slot.querySelectorAll('[data-id]')]
      .map((r) => (msgOf(r) || {}).id?.participant)
      .filter((p, i, all) => p && all.indexOf(p) === i)
      .map((p) => '<div data-jid="' + p + '">' + p.split('@')[0] + '</div>').join('');
  });
})();
`;
