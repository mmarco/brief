/**
 * The ONE Outlook Mail dev-fixture corpus (D139): two mailboxes served at the Graph client's terminal fetch, so the
 * real client, guard, throttle and connector run over it unchanged. Owned by src/main/devFixtures.ts
 * (BRIEF_OUTLOOK_MAIL_FIXTURE) and used by unit tests; never imported by production code. Writes mutate only this
 * in-memory corpus, and a token other than `fixture-at:<a fixture address>` is 401.
 */
import { MICROSOFT_CONSUMER_TENANT } from '../../source/accountKeys';
import type { OutlookFolderRole } from '../../source/payloads/outlook-mail';
import { GRAPH_ROOT, type GraphAttachmentMeta, type GraphMessage, type GraphRecipient } from './graph-client';

export const FIXTURE_PERSONAL = { address: 'fixture-user@outlook.com', tenantId: MICROSOFT_CONSUMER_TENANT } as const;
export const FIXTURE_WORK = {
  address: 'fixture-work@contoso.example',
  tenantId: '11111111-1111-1111-1111-111111111111',
} as const;

/** Scenario knobs: each queues the delta changes Graph would report, so the next check sees them. */
export interface OutlookCorpus {
  /** Moves message `id` to `folder` (a well-known role such as `deleteditems`, or a folder id). */
  move(address: string, id: string, folder: string): void;
  /** Gone for good: Graph answers 404 `ErrorItemNotFound` and the folder's changes report a removal. */
  destroy(address: string, id: string): void;
  /** Simulates a native edit between Brief's observation and a later guarded write. */
  editDraft(address: string, id: string, subject: string): void;
}
/** A message's Outlook flag, as Graph reports it. */
export type OutlookFlagStatus = GraphMessage['flag']['flagStatus'];
/**
 * `BRIEF_OUTLOOK_MAIL_FIXTURE_STARS` (complete-uat-ws03-chat-threads-stars D11): how every star write (a flag PATCH)
 * fails. `fail` is a 400 refusal, `offline` an unreachable network, `gone` a 404, and `hang` never answers until the
 * request is aborted (so a quit happens mid-write). The attempt is recorded and the flag is left as it was.
 */
export const OUTLOOK_FIXTURE_STAR_OUTCOMES = ['fail', 'offline', 'gone', 'hang'] as const;
export type OutlookFixtureStarOutcome = (typeof OUTLOOK_FIXTURE_STAR_OUTCOMES)[number];
/** The star writer's view of the corpus (D11): its flag writes, an external flag change, and a message's flag. */
export interface OutlookFixtureStars {
  /** Every star write this fixture answered (or failed), as `"<flagStatus> <message id>"`, in order. */
  writes: string[];
  /** An external flag change in whichever mailbox holds `id`, queued so the next check reads it; false if unknown. */
  setFlag(id: string, status: OutlookFlagStatus): boolean;
  /** The message's flag now, or null when no mailbox holds it. */
  flagOf(id: string): OutlookFlagStatus | null;
}
export interface OutlookFixture {
  fetchImpl: typeof fetch;
  /** Every request, as `"<METHOD> <pathname>"`. */
  calls: string[];
  corpus: OutlookCorpus;
  stars: OutlookFixtureStars;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

interface Folder {
  id: string;
  parentFolderId: string;
  displayName: string;
  role: OutlookFolderRole | null;
}
interface Attachment {
  meta: GraphAttachmentMeta;
  /** A cloud link's address, answered only by the single-attachment read (as Graph does). */
  sourceUrl?: string;
  /** The start of the `$value` bytes; the rest is a fixed filler up to the declared size. */
  head?: string;
  /** Bytes explicitly uploaded through this existing fixture, preserved exactly for readback. */
  bytes?: Uint8Array<ArrayBuffer>;
}
interface Mailbox {
  me: { id: string; userPrincipalName: string; mail: string; proxyAddresses: string[] };
  folders: Folder[];
  messages: Map<string, GraphMessage>;
  attachments: Map<string, Attachment[]>;
  /** Each folder's changes, in order; a delta token is a position in its folder's list. */
  changes: Map<string, Array<{ id: string; removed: boolean; folderId: string }>>;
  /** The personal Inbox's first delta read answers 429 once (Retry-After: 1). */
  throttleInbox: boolean;
}

const ROLE_FOLDERS: Array<[OutlookFolderRole, string]> = [
  ['inbox', 'Inbox'],
  ['sentitems', 'Sent Items'],
  ['drafts', 'Drafts'],
  ['archive', 'Archive'],
  ['junkemail', 'Junk Email'],
  ['deleteditems', 'Deleted Items'],
];

const person = (address: string, name: string): GraphRecipient => ({ emailAddress: { address, name } });

function foldersOf(account: 'p' | 'w', extra: Array<{ name: string; under: OutlookFolderRole }>): Folder[] {
  const root = `fx-${account}-msgfolderroot`;
  const roles: Folder[] = ROLE_FOLDERS.map(([role, displayName]) => ({
    id: `fx-${account}-${role}`,
    parentFolderId: root,
    displayName,
    role,
  }));
  const more: Folder[] = extra.map(({ name, under }) => ({
    id: `fx-${account}-${name.toLowerCase()}`,
    parentFolderId: `fx-${account}-${under}`,
    displayName: name,
    role: null,
  }));
  return [...roles, ...more];
}

interface MessageSpec {
  id: string;
  folder: string;
  ageMs: number;
  from: GraphRecipient;
  to: GraphRecipient[];
  subject: string;
  body: string;
  isRead: boolean;
  flagged?: boolean;
  isDraft?: boolean;
  conversationId: string;
  hasAttachments?: boolean;
}

function message(now: number, owa: string, s: MessageSpec): GraphMessage {
  const at = new Date(now - s.ageMs).toISOString();
  return {
    id: s.id,
    changeKey: `ck-${s.id}-1`,
    conversationId: s.conversationId,
    internetMessageId: `<${s.id}@fixture.example>`,
    parentFolderId: s.folder,
    subject: s.subject,
    bodyPreview: s.body,
    body: { contentType: 'html', content: `<html><body><p>${s.body}</p></body></html>` },
    receivedDateTime: at,
    sentDateTime: at,
    isRead: s.isRead,
    isDraft: s.isDraft ?? false,
    flag: { flagStatus: s.flagged ? 'flagged' : 'notFlagged' },
    categories: [],
    webLink: `${owa}/?ItemID=${encodeURIComponent(s.id)}&exvsurl=1&viewmodel=ReadMessageItem`,
    from: s.from,
    sender: s.from,
    toRecipients: s.to,
    ccRecipients: [],
    bccRecipients: [],
    replyTo: [],
    internetMessageHeaders: [
      { name: 'Message-ID', value: `<${s.id}@fixture.example>` },
      { name: 'Subject', value: s.subject },
    ],
    hasAttachments: s.hasAttachments ?? false,
  };
}

/** The corpus, with every time relative to `now`. */
function buildCorpus(now: number): Map<string, Mailbox> {
  const me = person(FIXTURE_PERSONAL.address, 'Fixture User');
  const ana = person('ana@example.com', 'Ana Costa');
  const personalSpecs: MessageSpec[] = [
    {
      id: 'fx-p-in-1',
      folder: 'fx-p-inbox',
      ageMs: DAY,
      from: ana,
      to: [me],
      subject: 'Launch plan',
      body: 'Here is the deck for Thursday, with last week’s notes and the plan on OneDrive.',
      isRead: false,
      flagged: true,
      conversationId: 'conv-plan',
      hasAttachments: true,
    },
    {
      id: 'fx-p-in-2',
      folder: 'fx-p-inbox',
      ageMs: 2 * DAY,
      from: person('dev@example.com', 'Dev Team'),
      to: [me],
      subject: 'Weekly build notes',
      body: 'The nightly build is green again.',
      isRead: true,
      conversationId: 'conv-build',
    },
    {
      id: 'fx-p-sent-1',
      folder: 'fx-p-sentitems',
      ageMs: DAY - HOUR,
      from: me,
      to: [ana],
      subject: 'Re: Launch plan',
      body: 'Thanks Ana, Thursday works.',
      isRead: true,
      conversationId: 'conv-plan',
    },
    {
      id: 'fx-p-draft-1',
      folder: 'fx-p-drafts',
      ageMs: 3 * DAY,
      from: me,
      to: [ana],
      subject: 'Agenda for the review',
      body: 'Draft agenda: goals, risks, dates.',
      isRead: true,
      isDraft: true,
      conversationId: 'conv-agenda',
    },
    {
      id: 'fx-p-arch-1',
      folder: 'fx-p-archive',
      ageMs: 10 * DAY,
      from: ana,
      to: [me],
      subject: 'Contract signed',
      body: 'The signed contract is on file.',
      isRead: true,
      conversationId: 'conv-contract',
    },
    {
      id: 'fx-p-cl-1',
      folder: 'fx-p-clients',
      ageMs: 5 * DAY,
      from: person('maria@client.example', 'Maria Silva'),
      to: [me],
      subject: 'Proposal feedback',
      body: 'We liked the proposal; two questions inside.',
      isRead: true,
      conversationId: 'conv-proposal',
    },
    {
      id: 'fx-p-junk-1',
      folder: 'fx-p-junkemail',
      ageMs: DAY,
      from: person('offers@promo.example', 'Offers'),
      to: [me],
      subject: 'You have won',
      body: 'Junk that Brief never reads.',
      isRead: false,
      conversationId: 'conv-junk',
    },
    {
      id: 'fx-p-del-1',
      folder: 'fx-p-deleteditems',
      ageMs: DAY,
      from: person('dev@example.com', 'Dev Team'),
      to: [me],
      subject: 'Old build notes',
      body: 'Deleted mail that Brief never reads.',
      isRead: true,
      conversationId: 'conv-build-old',
    },
    {
      id: 'fx-p-old-1',
      folder: 'fx-p-inbox',
      ageMs: 800 * DAY,
      from: ana,
      to: [me],
      subject: 'Kickoff',
      body: 'Outside every backfill window.',
      isRead: true,
      conversationId: 'conv-kickoff',
    },
  ];
  const work = person(FIXTURE_WORK.address, 'Fixture Work');
  const workSpecs: MessageSpec[] = [
    {
      id: 'fx-w-in-1',
      folder: 'fx-w-inbox',
      ageMs: DAY,
      from: person('dev@contoso.example', 'Contoso Dev'),
      to: [work],
      subject: 'Release checklist',
      body: 'Please review the release checklist before Friday.',
      isRead: false,
      conversationId: 'conv-release',
    },
  ];
  const personal: Mailbox = {
    me: {
      id: 'fx-user-personal',
      userPrincipalName: FIXTURE_PERSONAL.address,
      mail: FIXTURE_PERSONAL.address,
      proxyAddresses: [],
    },
    folders: foldersOf('p', [{ name: 'Clients', under: 'inbox' }]),
    messages: new Map(personalSpecs.map((s) => [s.id, message(now, 'https://outlook.live.com/owa', s)])),
    attachments: new Map([
      [
        'fx-p-in-1',
        [
          {
            meta: {
              id: 'fx-att-deck',
              '@odata.type': '#microsoft.graph.fileAttachment',
              name: 'deck.pdf',
              contentType: 'application/pdf',
              size: 1234,
              isInline: false,
            },
            head: '%PDF-1.4\n% Brief Outlook fixture\n',
          },
          {
            meta: {
              id: 'fx-att-notes',
              '@odata.type': '#microsoft.graph.itemAttachment',
              name: 'Notes from last week',
              contentType: null,
              size: 2048,
              isInline: false,
            },
            head: 'From: Ana Costa <ana@example.com>\r\nSubject: Notes from last week\r\nContent-Type: text/plain\r\n\r\n',
          },
          {
            meta: {
              id: 'fx-att-plan',
              '@odata.type': '#microsoft.graph.referenceAttachment',
              name: 'Launch plan.docx',
              contentType: null,
              size: 0,
              isInline: false,
            },
            sourceUrl: 'https://onedrive.live.com/redir?resid=FIXTURE!101',
          },
        ],
      ],
    ]),
    changes: new Map(),
    throttleInbox: true,
  };
  const workBox: Mailbox = {
    me: {
      id: 'fx-user-work',
      userPrincipalName: FIXTURE_WORK.address,
      mail: FIXTURE_WORK.address,
      proxyAddresses: [`SMTP:${FIXTURE_WORK.address}`],
    },
    folders: foldersOf('w', []),
    messages: new Map(workSpecs.map((s) => [s.id, message(now, 'https://outlook.office365.com/owa', s)])),
    attachments: new Map(),
    changes: new Map(),
    throttleInbox: false,
  };
  return new Map([
    [FIXTURE_PERSONAL.address, personal],
    [FIXTURE_WORK.address, workBox],
  ]);
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const refusal = (status: number, code: string): Response => reply(status, { error: { code, message: code } });
const notFound = (): Response => refusal(404, 'ErrorItemNotFound');

/** `size` bytes: `head`, then a fixed printable filler, the same on every read. */
function fixtureBytes(head: string, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const start = new TextEncoder().encode(head).subarray(0, size);
  out.set(start);
  for (let i = start.length; i < size; i++) out[i] = 0x41 + (i % 26);
  return out;
}

export function createOutlookFixture(
  options: { now?: () => number; starOutcome?: OutlookFixtureStarOutcome } = {},
): OutlookFixture {
  const boxes = buildCorpus((options.now ?? Date.now)());
  const calls: string[] = [];
  let draftSerial = 0;
  const uploadSessions = new Map<
    string,
    {
      box: Mailbox;
      messageId: string;
      name: string;
      contentType: string;
      size: number;
      received: number;
      chunks: Array<Uint8Array<ArrayBuffer>>;
    }
  >();

  const boxOf = (address: string): Mailbox => {
    const box = boxes.get(address);
    if (!box) throw new Error('outlook-fixture-unknown-account');
    return box;
  };
  const queue = (box: Mailbox, folderId: string, id: string, removed: boolean): void => {
    box.changes.set(folderId, [...(box.changes.get(folderId) ?? []), { id, removed, folderId }]);
  };
  const resolveFolder = (box: Mailbox, folder: string): Folder => {
    const found = box.folders.find((f) => f.role === folder || f.id === folder);
    if (!found) throw new Error('outlook-fixture-unknown-folder');
    return found;
  };
  const starWrites: string[] = [];
  /** Sets the flag as Graph does: a new change key and a change the folder's next delta reports. */
  const flag = (box: Mailbox, id: string, status: OutlookFlagStatus): GraphMessage | null => {
    const msg = box.messages.get(id);
    if (!msg) return null;
    const next = { ...msg, flag: { flagStatus: status }, changeKey: `${msg.changeKey}+` };
    box.messages.set(id, next);
    queue(box, msg.parentFolderId, id, false);
    return next;
  };
  const stars: OutlookFixtureStars = {
    writes: starWrites,
    setFlag: (id, status) => [...boxes.values()].some((box) => flag(box, id, status) !== null),
    flagOf: (id) => {
      for (const box of boxes.values()) {
        const msg = box.messages.get(id);
        if (msg) return msg.flag.flagStatus;
      }
      return null;
    },
  };
  const corpus: OutlookCorpus = {
    move(address, id, folder) {
      const box = boxOf(address);
      const msg = box.messages.get(id);
      if (!msg) throw new Error('outlook-fixture-unknown-message');
      const to = resolveFolder(box, folder).id;
      queue(box, msg.parentFolderId, id, true);
      box.messages.set(id, { ...msg, parentFolderId: to, changeKey: `${msg.changeKey}+` });
      queue(box, to, id, false);
    },
    destroy(address, id) {
      const box = boxOf(address);
      const msg = box.messages.get(id);
      if (!msg) throw new Error('outlook-fixture-unknown-message');
      box.messages.delete(id);
      box.attachments.delete(id);
      queue(box, msg.parentFolderId, id, true);
    },
    editDraft(address, id, subject) {
      const box = boxOf(address);
      const msg = box.messages.get(id);
      if (!msg?.isDraft) throw new Error('outlook-fixture-not-draft');
      box.messages.set(id, { ...msg, subject, changeKey: `${msg.changeKey}+` });
    },
  };

  const folderJson = (box: Mailbox, f: Folder) => ({
    id: f.id,
    parentFolderId: f.parentFolderId,
    displayName: f.displayName,
    childFolderCount: box.folders.filter((c) => c.parentFolderId === f.id).length,
  });

  function delta(box: Mailbox, folderId: string, url: URL): Response {
    const folder = box.folders.find((f) => f.id === folderId);
    if (!folder) return notFound();
    if (folder.role === 'inbox' && box.throttleInbox) {
      box.throttleInbox = false;
      return reply(429, { error: { code: 'TooManyRequests', message: 'TooManyRequests' } }, { 'retry-after': '1' });
    }
    const log = box.changes.get(folderId) ?? [];
    // Microsoft's own link form: lowercase `mailfolders` and OData key syntax (R1-C1).
    const link = `${GRAPH_ROOT}/me/mailfolders('${encodeURIComponent(folderId)}')/messages/delta?$deltatoken=${log.length}`;
    const token = url.searchParams.get('$deltatoken');
    if (token !== null) {
      const from = Number(token);
      if (!/^\d+$/.test(token) || from > log.length) return refusal(410, 'SyncStateNotFound');
      return reply(200, {
        value: log
          .slice(from)
          .map((c) =>
            c.removed ? { id: c.id, '@removed': { reason: 'deleted' } } : { id: c.id, parentFolderId: c.folderId },
          ),
        '@odata.deltaLink': link,
      });
    }
    let lower = -Infinity;
    const filter = url.searchParams.get('$filter');
    if (filter !== null) {
      const m = /^receivedDateTime ge (\S+)$/.exec(filter);
      lower = m ? Date.parse(m[1]!) : NaN;
      if (!Number.isFinite(lower)) return refusal(400, 'BadRequest');
    }
    const value = [...box.messages.values()]
      .filter((m) => m.parentFolderId === folderId && Date.parse(m.receivedDateTime ?? '') >= lower)
      .sort((a, b) => Date.parse(b.receivedDateTime ?? '') - Date.parse(a.receivedDateTime ?? ''))
      .map((m) => ({ id: m.id, parentFolderId: m.parentFolderId }));
    // A fresh walk lists the folder as it is now, which covers every change queued before it.
    return reply(200, { value, '@odata.deltaLink': link });
  }

  function route(box: Mailbox, url: URL): Response {
    // Graph reads `mailfolders('{id}')` as `mailFolders/{id}`.
    const path = url.pathname
      .slice('/v1.0'.length)
      .replace(/^\/me\/mailfolders(?=\/|\(|$)/i, '/me/mailFolders')
      .replace(/^\/me\/mailFolders\('([^/()']+)'\)/, '/me/mailFolders/$1');
    const parts = path.split('/').slice(1).map(decodeURIComponent);
    const [me, area, id, sub, aid, value, ...rest] = parts;
    if (me !== 'me' || rest.length) return refusal(400, 'BadRequest');
    if (area === undefined) {
      const { id: meId, userPrincipalName, mail, proxyAddresses } = box.me;
      return reply(200, { id: meId, userPrincipalName, mail, proxyAddresses });
    }
    if (area === 'mailFolders') {
      if (id === undefined) {
        const top = box.folders.filter((f) => !box.folders.some((p) => p.id === f.parentFolderId));
        return reply(200, { value: top.map((f) => folderJson(box, f)) });
      }
      if (sub === undefined) {
        const f = box.folders.find((x) => x.role === id);
        return f ? reply(200, folderJson(box, f)) : notFound();
      }
      if (sub === 'childFolders' && aid === undefined) {
        if (!box.folders.some((f) => f.id === id)) return notFound();
        return reply(200, { value: box.folders.filter((f) => f.parentFolderId === id).map((f) => folderJson(box, f)) });
      }
      if (sub === 'messages' && aid === 'delta' && value === undefined) return delta(box, id, url);
      return refusal(400, 'BadRequest');
    }
    if (area === 'messages' && id !== undefined) {
      const msg = box.messages.get(id);
      if (!msg) return notFound();
      if (sub === undefined) return reply(200, structuredClone(msg));
      if (sub !== 'attachments') return refusal(400, 'BadRequest');
      const list = box.attachments.get(id) ?? [];
      if (aid === undefined) return reply(200, { value: list.map((a) => a.meta) });
      const one = list.find((a) => a.meta.id === aid);
      if (!one) return notFound();
      if (value === undefined)
        return reply(200, { ...one.meta, ...(one.sourceUrl === undefined ? {} : { sourceUrl: one.sourceUrl }) });
      if (value !== '$value' || one.meta['@odata.type'] === '#microsoft.graph.referenceAttachment')
        return refusal(400, 'BadRequest');
      const bytes = one.bytes ?? fixtureBytes(one.head ?? '', one.meta.size ?? 0);
      return new Response(bytes, {
        status: 200,
        headers: { 'content-type': one.meta.contentType ?? 'message/rfc822', 'content-length': String(bytes.length) },
      });
    }
    return refusal(400, 'BadRequest');
  }

  /** `{"flag":{"flagStatus":"flagged"|"notFlagged"}}` and nothing else: the star writer's body; null otherwise. */
  const flagOnly = (data: Record<string, unknown>): 'flagged' | 'notFlagged' | null => {
    const f = data.flag as Record<string, unknown> | undefined;
    if (Object.keys(data).length !== 1 || !f || typeof f !== 'object' || Object.keys(f).length !== 1) return null;
    return f.flagStatus === 'flagged' || f.flagStatus === 'notFlagged' ? f.flagStatus : null;
  };
  const bodyOf = (body: unknown): Record<string, unknown> => {
    if (typeof body !== 'string') return {};
    try {
      const parsed: unknown = JSON.parse(body);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const applied = (msg: GraphMessage, data: Record<string, unknown>): GraphMessage => ({
    ...msg,
    subject: typeof data.subject === 'string' ? data.subject : msg.subject,
    body:
      data.body && typeof data.body === 'object' && typeof (data.body as { content?: unknown }).content === 'string'
        ? { contentType: 'html', content: (data.body as { content: string }).content }
        : msg.body,
    toRecipients: Array.isArray(data.toRecipients) ? (data.toRecipients as GraphRecipient[]) : msg.toRecipients,
    ccRecipients: Array.isArray(data.ccRecipients) ? (data.ccRecipients as GraphRecipient[]) : msg.ccRecipients,
    bccRecipients: Array.isArray(data.bccRecipients) ? (data.bccRecipients as GraphRecipient[]) : msg.bccRecipients,
    changeKey: `${msg.changeKey}+`,
  });
  function write(box: Mailbox, method: string, url: URL, data: Record<string, unknown>): Response {
    const parts = url.pathname.slice('/v1.0/'.length).split('/').map(decodeURIComponent);
    if (parts[0] !== 'me' || parts[1] !== 'messages') return refusal(400, 'BadRequest');
    const id = parts[2];
    if (!id && method === 'POST' && parts.length === 2) {
      const created = applied(
        message((options.now ?? Date.now)(), 'https://outlook.office.com', {
          id: `AAMk-fixture-compose-${++draftSerial}`,
          folder: box.folders.find((f) => f.role === 'drafts')!.id,
          ageMs: 0,
          from: person(box.me.mail, 'Fixture User'),
          to: [],
          subject: '',
          body: '',
          isRead: true,
          isDraft: true,
          conversationId: `fx-compose-${draftSerial}`,
        }),
        data,
      );
      created.sentDateTime = null;
      box.messages.set(created.id, created);
      queue(box, created.parentFolderId, created.id, false);
      return reply(201, structuredClone(created));
    }
    if (!id) return refusal(400, 'BadRequest');
    const current = box.messages.get(id);
    if (!current) return notFound();
    const action = parts[3];
    if (
      method === 'POST' &&
      ['createReply', 'createReplyAll', 'createForward'].includes(action ?? '') &&
      parts.length === 4
    ) {
      if (current.isDraft) return refusal(400, 'ErrorInvalidRequest');
      const created = applied(
        message((options.now ?? Date.now)(), 'https://outlook.office.com', {
          id: `AAMk-fixture-compose-${++draftSerial}`,
          folder: box.folders.find((f) => f.role === 'drafts')!.id,
          ageMs: 0,
          from: person(box.me.mail, 'Fixture User'),
          to: [],
          subject: `${action === 'createForward' ? 'Fwd' : 'Re'}: ${current.subject ?? ''}`,
          body: current.body.content,
          isRead: true,
          isDraft: true,
          conversationId: current.conversationId ?? `fx-compose-${draftSerial}`,
        }),
        data,
      );
      if (action !== 'createForward' && current.internetMessageId) {
        const prior = current.internetMessageHeaders?.find(
          (header) => header.name.toLowerCase() === 'references',
        )?.value;
        created.internetMessageHeaders = [
          ...(created.internetMessageHeaders ?? []),
          { name: 'In-Reply-To', value: current.internetMessageId },
          { name: 'References', value: [prior, current.internetMessageId].filter(Boolean).join(' ') },
        ];
      }
      created.sentDateTime = null;
      box.messages.set(created.id, created);
      queue(box, created.parentFolderId, created.id, false);
      return reply(201, structuredClone(created));
    }
    const starFlag = method === 'PATCH' && parts.length === 3 ? flagOnly(data) : null;
    if (starFlag) {
      // The star writer's one write (D11): the flag alone, on any held message, recorded before its outcome.
      starWrites.push(`${starFlag} ${id}`);
      if (options.starOutcome === 'fail') return refusal(400, 'ErrorInvalidRequest');
      if (options.starOutcome === 'gone') return notFound();
      return reply(200, structuredClone(flag(box, id, starFlag)));
    }
    if (!current.isDraft) return refusal(400, 'ErrorInvalidRequest');
    if (method === 'PATCH' && !action) {
      const next = applied(current, data);
      box.messages.set(id, next);
      return reply(200, structuredClone(next));
    }
    if (method === 'DELETE' && !action) {
      box.messages.delete(id);
      box.attachments.delete(id);
      queue(box, current.parentFolderId, id, true);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && action === 'send' && parts.length === 4) {
      const sent = box.folders.find((f) => f.role === 'sentitems')!.id;
      box.messages.set(id, {
        ...current,
        isDraft: false,
        sentDateTime: new Date((options.now ?? Date.now)()).toISOString(),
        parentFolderId: sent,
        changeKey: `${current.changeKey}+`,
      });
      queue(box, current.parentFolderId, id, true);
      queue(box, sent, id, false);
      return new Response(null, { status: 202 });
    }
    if (action !== 'attachments') return refusal(400, 'BadRequest');
    const attachmentId = parts[4];
    if (method === 'POST' && !attachmentId) {
      const bytes = new Uint8Array(Buffer.from(String(data.contentBytes ?? ''), 'base64'));
      const next: Attachment = {
        bytes,
        meta: {
          id: `AAMk-file-${++draftSerial}`,
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: String(data.name ?? 'file'),
          contentType: String(data.contentType ?? 'application/octet-stream'),
          size: bytes.length,
          isInline: false,
        },
      };
      box.attachments.set(id, [...(box.attachments.get(id) ?? []), next]);
      box.messages.set(id, { ...current, hasAttachments: true, changeKey: `${current.changeKey}+` });
      return reply(201, next.meta);
    }
    if (method === 'POST' && attachmentId === 'createUploadSession' && parts.length === 5) {
      const item = data.AttachmentItem as { name?: string; contentType?: string; size?: number } | undefined;
      if (!item || typeof item.size !== 'number') return refusal(400, 'BadRequest');
      const session = `fx-session-${++draftSerial}`;
      uploadSessions.set(session, {
        box,
        messageId: id,
        name: item.name ?? 'file',
        contentType: item.contentType ?? 'application/octet-stream',
        size: item.size,
        received: 0,
        chunks: [],
      });
      const uploadUrl = `https://outlook.office.com/api/v1.0/Users('fixture-user')/Messages('${id}')/AttachmentSessions('${session}')?token=fixture`;
      return reply(201, { uploadUrl });
    }
    if (method === 'DELETE' && attachmentId && parts.length === 5) {
      const remaining = (box.attachments.get(id) ?? []).filter((a) => a.meta.id !== attachmentId);
      box.attachments.set(id, remaining);
      box.messages.set(id, { ...current, hasAttachments: remaining.length > 0, changeKey: `${current.changeKey}+` });
      return new Response(null, { status: 204 });
    }
    return refusal(400, 'BadRequest');
  }

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    if (url.origin === 'https://outlook.office.com' && method === 'PUT') {
      const match = /\/AttachmentSessions\('([^']+)'\)$/.exec(url.pathname);
      const session = match ? uploadSessions.get(match[1]!) : undefined;
      if (!session || url.searchParams.get('token') !== 'fixture') return refusal(403, 'Forbidden');
      if (new Headers(init?.headers).has('authorization')) return refusal(400, 'BearerLeak');
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(new Headers(init?.headers).get('content-range') ?? '');
      if (!range || Number(range[1]) !== session.received || Number(range[3]) !== session.size)
        return refusal(400, 'BadRange');
      const chunk = new Uint8Array(await new Response(init?.body ?? request?.body ?? null).arrayBuffer());
      const end = Number(range[2]);
      if (end < session.received || end >= session.size || chunk.length !== end - session.received + 1)
        return refusal(400, 'BadRange');
      session.chunks.push(chunk);
      session.received = end + 1;
      if (session.received < session.size) return reply(202, { nextExpectedRanges: [`${session.received}-`] });
      const msg = session.box.messages.get(session.messageId)!;
      const meta: GraphAttachmentMeta = {
        id: `AAMk-file-${++draftSerial}`,
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: session.name,
        contentType: session.contentType,
        size: session.size,
        isInline: false,
      };
      const bytes = new Uint8Array(session.size);
      let offset = 0;
      for (const chunk of session.chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      session.box.attachments.set(session.messageId, [
        ...(session.box.attachments.get(session.messageId) ?? []),
        { meta, bytes },
      ]);
      session.box.messages.set(session.messageId, { ...msg, hasAttachments: true, changeKey: `${msg.changeKey}+` });
      uploadSessions.delete(match![1]!);
      return reply(201, meta);
    }
    const auth = new Headers(init?.headers ?? request?.headers).get('authorization') ?? '';
    const box = /^Bearer fixture-at:(.+)$/.exec(auth)?.[1];
    const mailbox = box === undefined ? undefined : boxes.get(box);
    if (!mailbox) return refusal(401, 'InvalidAuthenticationToken');
    if (url.origin !== 'https://graph.microsoft.com' || !url.pathname.startsWith('/v1.0/'))
      return refusal(400, 'BadRequest');
    if (method === 'GET') return route(mailbox, url);
    const data = bodyOf(init?.body);
    const signal = init?.signal ?? request?.signal ?? null;
    if (method === 'PATCH' && flagOnly(data) && (options.starOutcome === 'offline' || options.starOutcome === 'hang')) {
      const path = url.pathname.split('/');
      const id = path.length === 5 && path[3] === 'messages' ? decodeURIComponent(path[4] ?? '') : '';
      if (mailbox.messages.has(id)) {
        starWrites.push(`${flagOnly(data)} ${id}`);
        if (options.starOutcome === 'offline') throw new TypeError('fetch failed');
        await new Promise<never>((_, reject) => {
          const aborted = (): void =>
            reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
          if (signal?.aborted) aborted();
          else signal?.addEventListener('abort', aborted, { once: true });
        });
      }
    }
    return write(mailbox, method, url, data);
  };

  return { fetchImpl, calls, corpus, stars };
}
