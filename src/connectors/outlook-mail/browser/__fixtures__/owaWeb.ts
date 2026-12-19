/**
 * The fixture Outlook web app (add-browser-session-sources D10, tasks 7.2 to 7.7). It serves the app page and the
 * `service.svc` actions of the Outlook web app on the fixture page server's `mail.microsoft.localhost` host. The
 * spike recorded `FindConversation`, `GetConversationItems`, `GetAttachment` and the `UpdateItem` flag, sent with the
 * `x-owa-urlpostdata` header and the page's bearer token. Everything else here is the fixture design of this change,
 * and tasks 15.x confirm it on a real account:
 *
 * - `GET /mail/?login_hint=<address>` is the app page of that signed-in account. Without `login_hint` it is the page
 *   of the account that signed in last. An address that is not signed in, or no account at all, goes to the sign-in
 *   host. `GET /` goes to `/mail/` with the same query. The fixture counts the `login_hint` loads (`hintedLoads`): on
 *   the real app each one starts a silent authorize (2026-12-06), so the client opens the plain page first.
 * - A reply or forward (`ReplyToItem`, `ReplyAllToItem`, `ForwardItem`) needs the original's change key, as on the
 *   real app (2026-12-06); the fields on the response object replace the derived ones. A reply draft has the
 *   In-Reply-To and References headers of its original.
 * - The app page keeps the account in its sign-in cache (MSAL), as the real page does and `readSignedInIdentity` reads
 *   it (`outlookAccountCacheScript`). Like the real page, it shows the address nowhere else. Its script makes the app's first
 *   data call, a `FindFolder`, with a bearer token that only the page knows.
 * - `POST /owa/service.svc?action=<Action>&app=Mail` with the `action` header and the request in `x-owa-urlpostdata`
 *   (or in a JSON body) is a service call. It answers 401 without the bearer token of a signed-in account.
 * - Read actions: `FindFolder`, `FindConversation`, `GetConversationItems`, `GetItem`, `GetAttachment`. Ids on the
 *   wire are Exchange ids (`/` and `+`); the mailbox keeps the REST ids that Graph uses (`-` and `_`).
 *
 * The fixture records each request as `GET <path>` or `POST <Action>`, and counts the calls that change state.
 */
import { randomBytes } from 'node:crypto';
import { MICROSOFT_CONSUMER_TENANT } from '../../../../source/accountKeys';
import type { OutlookFolderRole } from '../../../../source/payloads/outlook-mail';
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import { outlookAccountCacheScript } from '../../../../shared/node/browser-session/testing/outlookAccountCache';
import type { GraphAttachmentMeta, GraphMessage, GraphRecipient } from '../../types';

export interface OwaFixtureAccount {
  email: string;
  tenant?: string;
  name?: string;
}

export interface OwaFixtureFolder {
  id: string;
  parentFolderId: string;
  displayName: string;
  role: OutlookFolderRole | 'msgfolderroot' | null;
}

export interface OwaFixtureAttachment {
  meta: GraphAttachmentMeta;
  bytes: Buffer;
}

export interface OwaFixtureMailbox {
  email: string;
  folders: OwaFixtureFolder[];
  messages: Map<string, GraphMessage>;
  attachments: Map<string, OwaFixtureAttachment[]>;
}

/** What the fixture serves in a changed form. */
export type OwaMalformed =
  | 'page'
  | 'folders'
  | 'conversations'
  | 'items'
  | 'item'
  | 'attachment'
  | 'attachment-http'
  | 'message-body'
  | 'event-body'
  | 'clipped-body'
  | 'attachment-missing-bytes'
  | 'attachment-invalid-bytes';

export interface OwaWebFixture {
  route: FixtureRoute;
  /** The requests the app answered: `GET <path>` without the query, or `POST <Action>`. */
  calls(): readonly string[];
  /** The service calls of the account with `email`, as `<Action>`. */
  actionsOf(email: string): readonly string[];
  /** How many calls changed state at the provider. */
  stateChanges(): number;
  mailbox(email: string): OwaFixtureMailbox;
  /** The message as the provider holds it now. */
  message(email: string, id: string): GraphMessage | undefined;
  /** Serves the named answers of the account with `email` (or of every account) in a changed form. */
  setMalformed(kind: OwaMalformed | null, email?: string): void;
  /** The next `times` reads of the conversation answer an error item for it, as a busy service does for 1 item. */
  refuseConversation(conversationId: string, times: number): void;
  /**
   * The message is served in another form in every read of it (make-source-imports-resilient 8.1): its `IsRead` is
   * not a boolean. The other messages of its conversation keep their form.
   */
  changeMessageForm(messageId: string): void;
  /** The next `times` conversation lists of the folder answer an error, as a refused folder does. */
  refuseFolder(folderId: string, times: number): void;
  /** Ends every fault of `refuseConversation`, `changeMessageForm` and `refuseFolder`. */
  heal(): void;
  /** The next service call answers 429 with this retry time, once. */
  throttleOnce(retryAfterSeconds: number): void;
  /** Every later service call answers this status until it is set to null. */
  setFailure(status: number | null): void;
  /** A new message in `folder` (a role or a folder id) of the mailbox of `email`. */
  add(
    email: string,
    o: { id: string; folder: string; subject: string; conversationId?: string; receivedMs?: number },
  ): void;
  /** Moves a message to `folder` (a role or a folder id); with `newId`, the move gives it that id. */
  move(email: string, id: string, folder: string, newId?: string): void;
  /** Deletes a message for good. */
  destroy(email: string, id: string): void;
  /** The calls that changed state for the account with `email`, as `<Action> <detail>`. */
  writes(email: string): readonly string[];
  /** How many sends (`UpdateItem` with `SendAndSaveCopy`) the account with `email` made. */
  sendCalls(email: string): number;
  /** The messages that a send put in Sent Items. */
  sent(email: string): readonly GraphMessage[];
  /** While false, a sent message is applied but not listed anywhere, so no read confirms it. Default true. */
  setSentVisible(visible: boolean): void;
  /**
   * The next flag change fails: `fail` answers an error item, `offline` 503, `gone` ErrorItemNotFound, and `ignored`
   * answers success without changing the flag.
   */
  setFlagOutcome(outcome: 'fail' | 'offline' | 'gone' | 'ignored' | null): void;
  /**
   * How many loads of the app page carried `login_hint`. On the real app (2026-12-06) each such load starts a silent
   * authorize at the sign-in host.
   */
  hintedLoads(): number;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** The Exchange form of a REST id, as the Outlook web app sends it. */
export const toEwsId = (rest: string): string => rest.replace(/-/g, '/').replace(/_/g, '+');
/** The REST form of an Exchange id, as Graph and Brief's records use it. */
export const toRestId = (ews: string): string => ews.replace(/\//g, '-').replace(/\+/g, '_');

const ROLE_FOLDERS: Array<[OutlookFolderRole, string]> = [
  ['inbox', 'Inbox'],
  ['sentitems', 'Sent Items'],
  ['drafts', 'Drafts'],
  ['archive', 'Archive'],
  ['junkemail', 'Junk Email'],
  ['deleteditems', 'Deleted Items'],
];

/** Folders below the root that are not mail, as the real app lists them: type, class, well-known name, name. */
const NON_MAIL_FOLDERS: Array<[string, string | null, string | null, string]> = [
  ['CalendarFolder:#Exchange', 'IPF.Appointment', 'calendar', 'Calendar'],
  ['ContactsFolder:#Exchange', 'IPF.Contact', 'contacts', 'Contacts'],
  ['TasksFolder:#Exchange', 'IPF.Task', 'tasks', 'Tasks'],
  ['Folder:#Exchange', 'IPF.Configuration', null, 'Settings'],
  ['Folder:#Exchange', null, null, 'Other'],
];

const person = (address: string, name: string): GraphRecipient => ({ emailAddress: { address, name } });

/** `size` bytes: `head`, then a fixed printable filler. */
export function owaFixtureBytes(head: string, size: number): Buffer {
  const out = Buffer.alloc(size);
  const start = Buffer.from(head, 'utf8').subarray(0, size);
  start.copy(out);
  for (let i = start.length; i < size; i++) out[i] = 0x41 + (i % 26);
  return out;
}

/** The PDF bytes of the personal mailbox's `deck.pdf`. */
export const OWA_FIXTURE_PDF = owaFixtureBytes('%PDF-1.4\n% Brief Outlook web fixture\n', 1234);
/** The message bytes of the personal mailbox's item attachment. */
export const OWA_FIXTURE_ITEM_MIME = Buffer.from(
  'From: Ana Costa <ana@example.com>\r\nSubject: Notes from last week\r\nContent-Type: text/plain\r\n\r\nNotes.\r\n',
);

interface Spec {
  id: string;
  folder: OutlookFolderRole | 'clients';
  ageMs: number;
  from: GraphRecipient;
  to: GraphRecipient[];
  subject: string;
  body: string;
  isRead: boolean;
  flagged?: boolean;
  isDraft?: boolean;
  conversationId: string;
}

/** A mailbox of the fixture. The first fixture address gets the personal corpus; any other a small work corpus. */
export function owaFixtureMailbox(email: string, now: number, prefix: string): OwaFixtureMailbox {
  const folderId = (role: string): string => `fx-${prefix}-${role}`;
  const folders: OwaFixtureFolder[] = [
    {
      id: folderId('msgfolderroot'),
      parentFolderId: '',
      displayName: 'Top of Information Store',
      role: 'msgfolderroot',
    },
    ...ROLE_FOLDERS.map(([role, displayName]) => ({
      id: folderId(role),
      parentFolderId: folderId('msgfolderroot'),
      displayName,
      role,
    })),
    { id: folderId('clients'), parentFolderId: folderId('inbox'), displayName: 'Clients', role: null },
  ];
  const me = person(email, prefix === 'p' ? 'Fixture User' : 'Fixture Work');
  const ana = person('ana@example.com', 'Ana Costa');
  const specs: Spec[] =
    prefix === 'p'
      ? [
          {
            id: `fx-${prefix}-in-1`,
            folder: 'inbox',
            ageMs: DAY,
            from: ana,
            to: [me],
            subject: 'Launch plan',
            body: 'Here is the deck for Thursday, with last week’s notes.',
            isRead: false,
            flagged: true,
            conversationId: 'conv-plan',
          },
          {
            id: `fx-${prefix}-in-2`,
            folder: 'inbox',
            ageMs: 2 * DAY,
            from: person('dev@example.com', 'Dev Team'),
            to: [me],
            subject: 'Weekly build notes',
            body: 'The nightly build is green again.',
            isRead: true,
            conversationId: 'conv-build',
          },
          {
            id: `fx-${prefix}-sent-1`,
            folder: 'sentitems',
            ageMs: DAY - HOUR,
            from: me,
            to: [ana],
            subject: 'Re: Launch plan',
            body: 'Thanks Ana, Thursday works.',
            isRead: true,
            conversationId: 'conv-plan',
          },
          {
            id: `fx-${prefix}-draft-1`,
            folder: 'drafts',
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
            id: `fx-${prefix}-arch-1`,
            folder: 'archive',
            ageMs: 10 * DAY,
            from: ana,
            to: [me],
            subject: 'Contract signed',
            body: 'The signed contract is on file.',
            isRead: true,
            conversationId: 'conv-contract',
          },
          {
            id: `fx-${prefix}-cl-1`,
            folder: 'clients',
            ageMs: 5 * DAY,
            from: person('maria@client.example', 'Maria Silva'),
            to: [me],
            subject: 'Proposal feedback',
            body: 'We liked the proposal; two questions inside.',
            isRead: true,
            conversationId: 'conv-proposal',
          },
          {
            id: `fx-${prefix}-junk-1`,
            folder: 'junkemail',
            ageMs: DAY,
            from: person('offers@promo.example', 'Offers'),
            to: [me],
            subject: 'You have won',
            body: 'Junk that Brief never reads.',
            isRead: false,
            conversationId: 'conv-junk',
          },
          {
            id: `fx-${prefix}-old-1`,
            folder: 'inbox',
            ageMs: 800 * DAY,
            from: ana,
            to: [me],
            subject: 'Kickoff',
            body: 'Outside every backfill window.',
            isRead: true,
            conversationId: 'conv-kickoff',
          },
        ]
      : [
          {
            id: `fx-${prefix}-in-1`,
            folder: 'inbox',
            ageMs: DAY,
            from: person('dev@contoso.example', 'Contoso Dev'),
            to: [me],
            subject: 'Release checklist',
            body: 'Please review the release checklist before Friday.',
            isRead: false,
            conversationId: `conv-${prefix}-release`,
          },
        ];
  const messages = new Map<string, GraphMessage>();
  for (const s of specs) {
    const at = new Date(now - s.ageMs).toISOString();
    messages.set(s.id, {
      id: s.id,
      changeKey: `ck-${s.id}-1`,
      conversationId: s.conversationId,
      internetMessageId: `<${s.id}@fixture.example>`,
      parentFolderId: folderId(s.folder),
      subject: s.subject,
      bodyPreview: s.body,
      body: { contentType: 'html', content: `<html><body><p>${s.body}</p></body></html>` },
      receivedDateTime: at,
      sentDateTime: at,
      isRead: s.isRead,
      isDraft: s.isDraft ?? false,
      flag: { flagStatus: s.flagged ? 'flagged' : 'notFlagged' },
      categories: [],
      webLink: null,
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
      hasAttachments: false,
    });
  }
  const attachments = new Map<string, OwaFixtureAttachment[]>();
  if (prefix === 'p') {
    messages.get(`fx-${prefix}-in-1`)!.hasAttachments = true;
    attachments.set(`fx-${prefix}-in-1`, [
      {
        meta: {
          id: 'fx-att-deck',
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: 'deck.pdf',
          contentType: 'application/pdf',
          size: OWA_FIXTURE_PDF.length,
          isInline: false,
        },
        bytes: OWA_FIXTURE_PDF,
      },
      {
        meta: {
          id: 'fx-att-notes',
          '@odata.type': '#microsoft.graph.itemAttachment',
          name: 'Notes from last week',
          contentType: null,
          size: OWA_FIXTURE_ITEM_MIME.length,
          isInline: false,
        },
        bytes: OWA_FIXTURE_ITEM_MIME,
      },
      {
        meta: {
          id: 'fx-att-plan',
          '@odata.type': '#microsoft.graph.referenceAttachment',
          name: 'Launch plan.docx',
          contentType: null,
          size: 0,
          isInline: false,
          sourceUrl: 'https://onedrive.live.com/redir?resid=FIXTURE!101',
        },
        bytes: Buffer.alloc(0),
      },
    ]);
  }
  return { email, folders, messages, attachments };
}

const json = (value: unknown, status = 200, headers: Record<string, string> = {}): FixtureReply => ({
  status,
  type: 'application/json; charset=utf-8',
  headers,
  body: JSON.stringify(value),
});
const html = (body: string): FixtureReply => ({ type: 'text/html; charset=utf-8', body });
const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const FLAG_TO_OWA = { notFlagged: 'NotFlagged', flagged: 'Flagged', complete: 'Complete' } as const;
const ATTACHMENT_TYPE: Readonly<Record<string, string>> = {
  '#microsoft.graph.fileAttachment': 'FileAttachment:#Exchange',
  '#microsoft.graph.itemAttachment': 'ItemAttachment:#Exchange',
  '#microsoft.graph.referenceAttachment': 'ReferenceAttachment:#Exchange',
};

const owaMailbox = (r: GraphRecipient) => ({
  Name: r.emailAddress?.name ?? null,
  EmailAddress: r.emailAddress?.address ?? null,
  RoutingType: 'SMTP',
});

/**
 * What a read asked of each message: the `AdditionalProperties` field names, and whether it named the web app's
 * `ItemPart` shape. Without a view, a message has every field (the write handlers).
 */
export interface OwaItemView {
  asked: ReadonlySet<unknown>;
  itemPart: boolean;
}

/** The view of a `GetItem` or `GetConversationItems` request body. */
export function itemView(body: Record<string, unknown>): OwaItemView {
  const shape = (body.ItemShape ?? {}) as { AdditionalProperties?: Array<{ FieldURI?: unknown }> };
  return {
    asked: new Set((shape.AdditionalProperties ?? []).map((p) => p.FieldURI)),
    itemPart: body.ShapeName === 'ItemPart',
  };
}

/**
 * A message in the Outlook web app's JSON form. As the real app (2026-12-06): `AllProperties` gives the full `Body`
 * (with `IsTruncated`), but `Preview` and `InternetMessageHeaders` (`{ HeaderName, Value }`) only when the request
 * asks for them. The `ItemPart` shape gives `UniqueBody` instead of `Body`.
 */
export function owaMessageJson(
  m: GraphMessage,
  attachments: readonly OwaFixtureAttachment[],
  view?: OwaItemView,
): Record<string, unknown> {
  const has = (field: string): boolean => !view || view.asked.has(field);
  // Read back newly staged drafts the way Exchange does. Sent messages use the stored sender and body.
  const staged = m.isDraft && m.id.startsWith('fx-draft-');
  const body = {
    BodyType: m.body.contentType === 'html' ? 'HTML' : 'Text',
    IsTruncated: false,
    Value:
      staged && m.body.contentType === 'html'
        ? `<html><head>\r\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body>${m.body.content}</body></html>`
        : m.body.content,
  };
  return {
    __type: 'Message:#Exchange',
    ItemId: { __type: 'ItemId:#Exchange', Id: toEwsId(m.id), ChangeKey: m.changeKey },
    ParentFolderId: { __type: 'FolderId:#Exchange', Id: toEwsId(m.parentFolderId), ChangeKey: 'fck' },
    ConversationId: m.conversationId ? { __type: 'ItemId:#Exchange', Id: toEwsId(m.conversationId) } : null,
    Subject: m.subject,
    ...(has('Preview') || view?.itemPart ? { Preview: m.bodyPreview } : {}),
    ...(view?.itemPart ? { UniqueBody: body } : { Body: body }),
    DateTimeReceived: m.receivedDateTime,
    DateTimeSent: m.sentDateTime,
    IsRead: m.isRead,
    IsDraft: m.isDraft,
    Flag: { FlagStatus: FLAG_TO_OWA[m.flag.flagStatus] },
    Categories: m.categories,
    From: !staged && m.from ? { Mailbox: owaMailbox(m.from) } : null,
    Sender: !staged && m.sender ? { Mailbox: owaMailbox(m.sender) } : null,
    ToRecipients: m.toRecipients.map(owaMailbox),
    CcRecipients: m.ccRecipients.map(owaMailbox),
    BccRecipients: m.bccRecipients.map(owaMailbox),
    ReplyTo: m.replyTo.map(owaMailbox),
    InternetMessageId: m.internetMessageId,
    ...(has('InternetMessageHeaders')
      ? {
          InternetMessageHeaders: (m.internetMessageHeaders ?? []).map((h) => ({
            HeaderName: h.name,
            Value: h.value,
          })),
        }
      : {}),
    HasAttachments: m.hasAttachments,
    // As the real app (2026-12-06): `AllProperties` gives `Attachments` only when the request asks for them.
    ...(attachments.length && has('Attachments')
      ? {
          Attachments: attachments.map((a) => ({
            __type: ATTACHMENT_TYPE[a.meta['@odata.type']] ?? 'FileAttachment:#Exchange',
            AttachmentId: { Id: toEwsId(a.meta.id) },
            Name: a.meta.name,
            ContentType: a.meta.contentType,
            Size: staged && a.meta.size !== null ? a.meta.size + 32 : a.meta.size,
            IsInline: a.meta.isInline,
            ContentId: a.meta.contentId ?? null,
            LastModifiedTime: m.receivedDateTime,
            AttachmentOriginalUrl: '',
            ...(a.meta.sourceUrl ? { AttachLongPathName: a.meta.sourceUrl } : {}),
          })),
        }
      : {}),
  };
}

const success = (extra: Record<string, unknown>) => ({ ResponseClass: 'Success', ResponseCode: 'NoError', ...extra });
const failureItem = (code: string) => ({ ResponseClass: 'Error', ResponseCode: code, MessageText: code });
const responseMessages = (items: unknown[]) => ({ Body: { ResponseMessages: { Items: items } } });

/** The handler of a service action for the mailbox of a signed-in account; undefined for an unknown action. */
export type OwaActionHandler = (
  box: OwaFixtureMailbox,
  request: { Body?: Record<string, unknown> },
) => FixtureReply | undefined;

export interface OwaWebFixtureOptions {
  /** The signed-in accounts, in Microsoft's order. The last one is the account that signed in last. */
  accounts(): readonly OwaFixtureAccount[];
  now?: () => number;
  /** More actions, for the writes of tasks 7.5 and 7.6. They answer before the read actions. */
  actions?: Readonly<Record<string, OwaActionHandler>>;
  /** Counts a call that changed state. */
  onStateChange?: () => void;
}

const READ_ACTIONS = new Set([
  'FindFolder',
  'FindConversation',
  'GetConversationItems',
  'GetItem',
  'GetAttachment',
  'FindItem',
]);

export function createOwaWebFixture(o: OwaWebFixtureOptions): OwaWebFixture & {
  /** Counts a call that changed state, for write handlers. */
  changed(): void;
} {
  const now = o.now ?? Date.now;
  const calls: string[] = [];
  const actions = new Map<string, string[]>();
  const boxes = new Map<string, OwaFixtureMailbox>();
  /** The page's bearer token of each address. It exists only in the app page. */
  const tokens = new Map<string, string>();
  const malformed = new Map<string, OwaMalformed>();
  const refusedConversations = new Map<string, number>();
  const refusedFolders = new Map<string, number>();
  const changedMessages = new Set<string>();
  /** A message of another form: `IsRead` is not a boolean. */
  const formOf = (id: string, json: Record<string, unknown>): Record<string, unknown> =>
    changedMessages.has(id) ? { ...json, IsRead: 'unknown' } : json;
  let throttle: number | null = null;
  let failure: number | null = null;
  let stateChanges = 0;

  const key = (email: string): string => email.trim().toLowerCase();
  const mailboxOf = (email: string): OwaFixtureMailbox => {
    const k = key(email);
    let box = boxes.get(k);
    if (!box) {
      box = owaFixtureMailbox(k, now(), boxes.size === 0 && k === 'fixture-user@outlook.com' ? 'p' : `w${boxes.size}`);
      boxes.set(k, box);
    }
    return box;
  };
  // The personal corpus belongs to the first fixture address, whenever it is first asked for.
  mailboxOf('fixture-user@outlook.com');
  const tokenOf = (email: string): string => {
    const k = key(email);
    let token = tokens.get(k);
    if (!token) {
      token = `owa-bearer-${randomBytes(12).toString('hex')}`;
      tokens.set(k, token);
    }
    return token;
  };
  const isMalformed = (kind: OwaMalformed, email: string): boolean =>
    malformed.get(key(email)) === kind || malformed.get('*') === kind;
  const folderOf = (box: OwaFixtureMailbox, folder: string): OwaFixtureFolder => {
    const found = box.folders.find((f) => f.role === folder || f.id === folder);
    if (!found) throw new Error('owa-fixture-unknown-folder');
    return found;
  };

  const appPage = (account: OwaFixtureAccount): string => {
    const tenant = account.tenant ?? MICROSOFT_CONSUMER_TENANT;
    const first = {
      __type: 'FindFolderJsonRequest:#Exchange',
      Header: { __type: 'JsonRequestHeaders:#Exchange', RequestServerVersion: 'V2018_01_08' },
      Body: {
        __type: 'FindFolderRequest:#Exchange',
        FolderShape: { __type: 'FolderResponseShape:#Exchange', BaseShape: 'Default' },
        ParentFolderIds: [{ __type: 'DistinguishedFolderId:#Exchange', Id: 'msgfolderroot' }],
        Traversal: 'Deep',
      },
    };
    return `<!doctype html><title>Outlook</title><link rel="icon" href="data:,">
<div role="main" id="folders"></div>
<script>
${outlookAccountCacheScript({ email: account.email, ...(account.name ? { name: account.name } : {}), tenant })}
// The web app's own bearer token. It exists only in this page.
const TOKEN = ${JSON.stringify(tokenOf(account.email))};
fetch('/owa/service.svc?action=FindFolder&app=Mail', {
  method: 'POST',
  headers: {
    authorization: 'Bearer ' + TOKEN,
    action: 'FindFolder',
    'x-owa-urlpostdata': encodeURIComponent(${JSON.stringify(JSON.stringify(first))}),
    'x-req-source': 'Mail',
  },
}).then((r) => r.json()).then((answer) => {
  document.getElementById('folders').textContent = JSON.stringify(answer).length + ' bytes';
}).catch(() => undefined);
</script>`;
  };

  const conversationsIn = (box: OwaFixtureMailbox, folderId: string) => {
    const latest = new Map<string, number>();
    for (const m of box.messages.values()) {
      if (m.parentFolderId !== folderId || !m.conversationId) continue;
      const at = Date.parse(m.receivedDateTime ?? '');
      latest.set(m.conversationId, Math.max(latest.get(m.conversationId) ?? 0, at));
    }
    return [...latest.entries()]
      .map(([id, at]) => ({ id, at }))
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  };

  const readActions: Record<string, OwaActionHandler> = {
    FindFolder(box, request) {
      if (isMalformed('folders', box.email)) return json(responseMessages([success({ RootFolder: { Folders: 'x' } })]));
      // As the real app (2026-12-06): a deep walk without paging answers 400.
      if (request.Body?.Traversal === 'Deep' && !request.Body?.Paging) return json({ error: 'paging required' }, 400);
      // As the real app (2026-12-06): the `Default` shape gives the id, the name and the counts. The parent, the class
      // and the well-known name come only when `AdditionalProperties` asks for them. The root also holds folders that
      // are not mail.
      const shape = (request.Body?.FolderShape ?? {}) as { AdditionalProperties?: Array<{ FieldURI?: unknown }> };
      const asked = new Set((shape.AdditionalProperties ?? []).map((p) => p.FieldURI));
      const root = box.folders.find((f) => f.role === 'msgfolderroot');
      const listed: Array<{ f: OwaFixtureFolder; type: string; folderClass: string | null; role: string | null }> = [
        ...box.folders
          .filter((f) => f.role !== 'msgfolderroot')
          .map((f) => ({ f, type: 'Folder:#Exchange', folderClass: 'IPF.Note', role: f.role })),
        ...NON_MAIL_FOLDERS.map(([type, folderClass, role, displayName]) => ({
          f: {
            id: `${root?.id ?? 'fx'}-${displayName.toLowerCase()}`,
            parentFolderId: root?.id ?? '',
            displayName,
            role: null,
          },
          type,
          folderClass,
          role,
        })),
      ];
      return json(
        responseMessages([
          success({
            __type: 'FindFolderResponseMessage:#Exchange',
            RootFolder: {
              __type: 'FindFolderParentWrapper:#Exchange',
              IndexedPagingOffset: listed.length,
              TotalItemsInView: listed.length,
              IncludesLastItemInRange: true,
              CustomSorted: false,
              Folders: listed.map(({ f, type, folderClass, role }) => ({
                __type: type,
                FolderId: { __type: 'FolderId:#Exchange', Id: toEwsId(f.id), ChangeKey: 'fck' },
                ...(asked.has('ParentFolderId')
                  ? {
                      ParentFolderId: { __type: 'FolderId:#Exchange', Id: toEwsId(f.parentFolderId), ChangeKey: 'pck' },
                    }
                  : {}),
                ...(asked.has('FolderClass') && folderClass !== null ? { FolderClass: folderClass } : {}),
                DisplayName: f.displayName,
                ...(asked.has('DistinguishedFolderId') && role ? { DistinguishedFolderId: role } : {}),
                TotalCount: [...box.messages.values()].filter((m) => m.parentFolderId === f.id).length,
                ChildFolderCount: box.folders.filter((c) => c.parentFolderId === f.id).length,
                UnreadCount: [...box.messages.values()].filter((m) => m.parentFolderId === f.id && !m.isRead).length,
              })),
            },
          }),
        ]),
      );
    },
    FindConversation(box, request) {
      const body = request.Body ?? {};
      const parent = (body.ParentFolderId as { BaseFolderId?: { Id?: unknown } } | undefined)?.BaseFolderId?.Id;
      const paging = (body.Paging ?? {}) as { Offset?: unknown; MaxEntriesReturned?: unknown };
      const offset = typeof paging.Offset === 'number' ? paging.Offset : 0;
      const max = typeof paging.MaxEntriesReturned === 'number' ? paging.MaxEntriesReturned : 25;
      if (typeof parent !== 'string') return json({ Body: failureItem('ErrorInvalidRequest') }, 200);
      const folderId = toRestId(parent);
      if (!box.folders.some((f) => f.id === folderId)) return json({ Body: failureItem('ErrorFolderNotFound') });
      const folderRefusals = refusedFolders.get(folderId) ?? 0;
      if (folderRefusals > 0) {
        refusedFolders.set(folderId, folderRefusals - 1);
        return json({ Body: failureItem('ErrorInternalServerError') });
      }
      if (isMalformed('conversations', box.email)) return json({ Body: success({ Conversations: 'x' }) });
      const all = conversationsIn(box, folderId);
      const page = all.slice(offset, offset + max);
      // As the real app (2026-12-06): the `IdOnly` shape gives the conversation id and the family id only. The
      // delivery time comes when `AdditionalProperties` asks for `ConversationLastDeliveryTime`.
      const shape = (body.ConversationShape ?? {}) as {
        BaseShape?: unknown;
        AdditionalProperties?: Array<{ FieldURI?: unknown }>;
      };
      const asked = new Set((shape.AdditionalProperties ?? []).map((p) => p.FieldURI));
      const idOnly = shape.BaseShape === 'IdOnly';
      return json({
        Body: success({
          FolderId: { __type: 'FolderId:#Exchange', Id: toEwsId(folderId), ChangeKey: 'fck' },
          Conversations: page.map((c) => ({
            __type: 'Conversation:#Exchange',
            ConversationId: { __type: 'ItemId:#Exchange', Id: toEwsId(c.id) },
            ConversationTopic: null,
            FamilyId: { __type: 'ItemId:#Exchange', Id: toEwsId(`family-${c.id}`) },
            ...(!idOnly || asked.has('ConversationLastDeliveryTime')
              ? { LastDeliveryTime: new Date(c.at).toISOString() }
              : {}),
            ...(idOnly
              ? {}
              : { MessageCount: [...box.messages.values()].filter((m) => m.conversationId === c.id).length }),
          })),
          TotalConversationsInView: all.length,
          IndexedOffset: offset + page.length,
        }),
      });
    },
    GetConversationItems(box, request) {
      const body = request.Body ?? {};
      const asked = (body.Conversations ?? []) as Array<{ ConversationId?: { Id?: unknown } }>;
      // A changed answer: its list of answer items has another form (1 item of another form is `changeMessageForm`).
      if (isMalformed('items', box.email)) return json({ Body: { ResponseMessages: { Items: 'x' } } });
      // As the real app (2026-12-06): more than 100 items answers ErrorInvalidOperation, each conversation gives at most
      // `MaxItemsToReturn` nodes in the asked order, and `TotalConversationNodesCount` counts them all.
      const max = typeof body.MaxItemsToReturn === 'number' ? body.MaxItemsToReturn : 100;
      if (max > 100) return json(responseMessages(asked.map(() => failureItem('ErrorInvalidOperation'))));
      const view = itemView(body);
      const descending = body.SortOrder === 'DateOrderDescending';
      return json(
        responseMessages(
          asked.map((c) => {
            const id = typeof c.ConversationId?.Id === 'string' ? toRestId(c.ConversationId.Id) : '';
            const items = [...box.messages.values()]
              .filter((m) => m.conversationId === id)
              .sort((a, b) => Date.parse(a.receivedDateTime ?? '') - Date.parse(b.receivedDateTime ?? ''));
            if (!items.length) return failureItem('ErrorItemNotFound');
            const refusals = refusedConversations.get(id) ?? 0;
            if (refusals > 0) {
              refusedConversations.set(id, refusals - 1);
              return failureItem('ErrorInternalServerError');
            }
            const ordered = descending ? items.reverse() : items;
            return success({
              __type: 'ItemInfoResponseMessage:#Exchange',
              Conversation: {
                ConversationId: { __type: 'ItemId:#Exchange', Id: toEwsId(id) },
                SyncState: 'fixture-sync-state',
                TotalConversationNodesCount: items.length,
                LastModifiedTime: null,
                ConversationDiagnosticsInfo: null,
                ConversationNodes: ordered.slice(0, max).map((m) => ({
                  InternetMessageId: m.internetMessageId,
                  IsRootNode: false,
                  Items: [formOf(m.id, owaMessageJson(m, box.attachments.get(m.id) ?? [], view))],
                })),
              },
            });
          }),
        ),
      );
    },
    // The Internet Message-ID search of 1 folder, as the real app answered it (2026-12-07, IdOnly items).
    FindItem(box, request) {
      const body = request.Body ?? {};
      const parents = (body.ParentFolderIds ?? []) as Array<{ Id?: unknown }>;
      const folderId = typeof parents[0]?.Id === 'string' ? toRestId(parents[0].Id) : '';
      const restriction = body.Restriction as
        { Item?: { Item?: { FieldURI?: unknown }; FieldURIOrConstant?: { Item?: { Value?: unknown } } } } | undefined;
      const field = restriction?.Item?.Item?.FieldURI;
      const value = restriction?.Item?.FieldURIOrConstant?.Item?.Value;
      if (parents.length !== 1 || field !== 'InternetMessageId' || typeof value !== 'string')
        return json(responseMessages([failureItem('ErrorInvalidRequest')]));
      if (!box.folders.some((f) => f.id === folderId))
        return json(responseMessages([failureItem('ErrorFolderNotFound')]));
      const found = [...box.messages.values()].filter(
        (m) => m.parentFolderId === folderId && m.internetMessageId === value,
      );
      return json(
        responseMessages([
          success({
            RootFolder: {
              TotalItemsInView: found.length,
              IncludesLastItemInRange: true,
              Items: found.map((m) => ({ __type: 'Message:#Exchange', ItemId: { Id: toEwsId(m.id) } })),
            },
          }),
        ]),
      );
    },
    GetItem(box, request) {
      const body = request.Body ?? {};
      const ids = (body.ItemIds ?? []) as Array<{ Id?: unknown }>;
      if (isMalformed('item', box.email)) return json({ Body: { ResponseMessages: { Items: 'x' } } });
      const view = itemView(body);
      // As the real app (2026-12-06): an `IdOnly` item has its folder only when `ItemParentId` is asked for.
      const idOnly = (body.ItemShape as { BaseShape?: unknown } | undefined)?.BaseShape === 'IdOnly';
      return json(
        responseMessages(
          ids.map((i) => {
            const raw = typeof i.Id === 'string' ? i.Id : '';
            if (!raw) return failureItem('ErrorInvalidIdMalformed');
            const m = box.messages.get(toRestId(raw));
            if (!m) return failureItem('ErrorItemNotFound');
            const item = formOf(m.id, owaMessageJson(m, box.attachments.get(m.id) ?? [], view));
            return success({
              Items: [
                idOnly
                  ? {
                      __type: item.__type,
                      ItemId: item.ItemId,
                      ...(view.asked.has('IsRead') ? { IsRead: item.IsRead } : {}),
                      ...(view.asked.has('ItemParentId') ? { ParentFolderId: item.ParentFolderId } : {}),
                    }
                  : item,
              ],
            });
          }),
        ),
      );
    },
    GetAttachment(box, request) {
      const ids = ((request.Body ?? {}).AttachmentIds ?? []) as Array<{ Id?: unknown }>;
      if (isMalformed('attachment-http', box.email)) return json({ error: 'synthetic' }, 400);
      if (isMalformed('attachment', box.email)) return json(responseMessages([success({ Attachments: 'x' })]));
      // Outlook rejects explicit MIME response shapes on the observed web route.
      if (request.Body?.AttachmentShape) return json({ error: 'ErrorInvalidRequest' }, 400);
      return json(
        responseMessages(
          ids.map((i) => {
            const id = typeof i.Id === 'string' ? toRestId(i.Id) : '';
            for (const list of box.attachments.values()) {
              const a = list.find((x) => x.meta.id === id);
              if (!a) continue;
              const type = ATTACHMENT_TYPE[a.meta['@odata.type']] ?? 'FileAttachment:#Exchange';
              return success({
                Attachments: [
                  {
                    __type: type,
                    AttachmentId: { Id: toEwsId(a.meta.id) },
                    Name: a.meta.name,
                    ContentType: a.meta.contentType,
                    Size: a.meta.size,
                    ...(isMalformed('message-body', box.email) ||
                    isMalformed('event-body', box.email) ||
                    isMalformed('clipped-body', box.email)
                      ? {
                          Item: {
                            __type: isMalformed('event-body', box.email)
                              ? 'CalendarItem:#Exchange'
                              : 'Message:#Exchange',
                            Subject: 'Notes',
                            Body: {
                              BodyType: 'HTML',
                              Value:
                                '<p>Saved notes</p><script>hidden()</script><img src="https://example.com/tracker">',
                              IsTruncated: isMalformed('clipped-body', box.email),
                            },
                            HasAttachments: false,
                          },
                        }
                      : isMalformed('attachment-missing-bytes', box.email)
                        ? { Item: {} }
                        : isMalformed('attachment-invalid-bytes', box.email)
                          ? { Content: 'private invalid base64!' }
                          : type === 'ItemAttachment:#Exchange'
                            ? { Item: { MimeContent: { CharacterSet: 'UTF-8', Value: a.bytes.toString('base64') } } }
                            : { Content: a.bytes.toString('base64') }),
                  },
                ],
              });
            }
            return failureItem('ErrorItemNotFound');
          }),
        ),
      );
    },
  };

  // The write actions of tasks 7.5 and 7.6: compose drafts, send and flags. Each call that applies counts as a change.
  const writes = new Map<string, string[]>();
  const sends = new Map<string, number>();
  const sentBox = new Map<string, GraphMessage[]>();
  let sentVisible = true;
  let flagOutcome: 'fail' | 'offline' | 'gone' | 'ignored' | null = null;
  let serial = 0;
  let hinted = 0;
  const wrote = (box: OwaFixtureMailbox, entry: string): void => {
    writes.set(box.email, [...(writes.get(box.email) ?? []), entry]);
    stateChanges += 1;
    o.onStateChange?.();
  };
  type Wire = { Name?: unknown; EmailAddress?: unknown };
  const fromWire = (list: unknown): GraphRecipient[] =>
    Array.isArray(list)
      ? (list as Wire[]).flatMap((r) =>
          typeof r?.EmailAddress === 'string'
            ? [{ emailAddress: { address: r.EmailAddress, ...(typeof r.Name === 'string' ? { name: r.Name } : {}) } }]
            : [],
        )
      : [];
  const bodyOf = (b: unknown): GraphMessage['body'] | null => {
    const value = b as { BodyType?: unknown; Value?: unknown } | undefined;
    return typeof value?.Value === 'string'
      ? { contentType: value.BodyType === 'Text' ? 'text' : 'html', content: value.Value }
      : null;
  };
  const roleId = (box: OwaFixtureMailbox, role: string): string => folderOf(box, role).id;
  const itemRef = (m: GraphMessage) => ({
    __type: 'Message:#Exchange',
    ItemId: { Id: toEwsId(m.id), ChangeKey: m.changeKey },
  });
  const bump = (m: GraphMessage): GraphMessage => ({ ...m, changeKey: `${m.changeKey}+` });
  const writeActions: Record<string, OwaActionHandler> = {
    CreateItem(box, request) {
      const body = request.Body ?? {};
      if (body.MessageDisposition !== 'SaveOnly') return json({ Body: failureItem('ErrorInvalidRequest') });
      const item = (Array.isArray(body.Items) ? body.Items[0] : undefined) as Record<string, unknown> | undefined;
      if (!item) return json({ Body: failureItem('ErrorInvalidRequest') });
      const id = `fx-draft-${++serial}`;
      const at = new Date(now()).toISOString();
      const me = person(box.email, 'Fixture User');
      let draft: GraphMessage = {
        id,
        changeKey: `ck-${id}-1`,
        conversationId: `conv-${id}`,
        internetMessageId: `<${id}@fixture.example>`,
        parentFolderId: roleId(box, 'drafts'),
        subject: typeof item.Subject === 'string' ? item.Subject : '',
        bodyPreview: '',
        body: bodyOf(item.Body) ?? { contentType: 'html', content: '' },
        receivedDateTime: at,
        sentDateTime: null,
        isRead: true,
        isDraft: true,
        flag: { flagStatus: 'notFlagged' },
        categories: [],
        webLink: null,
        from: me,
        sender: me,
        toRecipients: fromWire(item.ToRecipients),
        ccRecipients: fromWire(item.CcRecipients),
        bccRecipients: fromWire(item.BccRecipients),
        replyTo: [],
        internetMessageHeaders: [],
        hasAttachments: false,
      };
      const type = String(item.__type ?? '');
      if (type !== 'Message:#Exchange') {
        const reference = item.ReferenceItemId as { Id?: unknown; ChangeKey?: unknown } | undefined;
        const ref = reference?.Id;
        const parent = typeof ref === 'string' ? box.messages.get(toRestId(ref)) : undefined;
        if (!parent || parent.isDraft) return json(responseMessages([failureItem('ErrorItemNotFound')]));
        // As the real app (2026-12-06): a response object without the original's change key is refused.
        if (typeof reference?.ChangeKey !== 'string')
          return json(responseMessages([failureItem('ErrorChangeKeyRequiredForWriteOperations')]));
        if (reference.ChangeKey !== parent.changeKey)
          return json(responseMessages([failureItem('ErrorIrresolvableConflict')]));
        const forward = type === 'ForwardItem:#Exchange';
        // The fields that the response object gives replace the ones that Exchange derives from the original.
        draft = {
          ...draft,
          conversationId: parent.conversationId,
          subject:
            typeof item.Subject === 'string' ? item.Subject : `${forward ? 'FW' : 'RE'}: ${parent.subject ?? ''}`,
          toRecipients: Array.isArray(item.ToRecipients)
            ? fromWire(item.ToRecipients)
            : forward
              ? []
              : parent.from
                ? [parent.from]
                : [],
          ccRecipients: fromWire(item.CcRecipients),
          bccRecipients: fromWire(item.BccRecipients),
          body: bodyOf(item.NewBodyContent) ?? draft.body,
        };
        // A reply draft names its original in In-Reply-To and References, as the fixture Graph did; compose proves the
        // reply's thread from them. Not yet confirmed on a real account (TODOS.md).
        if (!forward && parent.internetMessageId) {
          const prior = parent.internetMessageHeaders?.find((h) => h.name.toLowerCase() === 'references')?.value;
          draft.internetMessageHeaders = [
            { name: 'In-Reply-To', value: parent.internetMessageId },
            { name: 'References', value: [prior, parent.internetMessageId].filter(Boolean).join(' ') },
          ];
        }
        if (forward) {
          const files = (box.attachments.get(parent.id) ?? []).map((a, i) => ({
            ...a,
            meta: { ...a.meta, id: `${id}-att-${i}` },
          }));
          box.attachments.set(id, files);
          draft.hasAttachments = files.length > 0;
        }
      }
      box.messages.set(id, draft);
      wrote(box, `CreateItem ${id}`);
      return json(responseMessages([success({ Items: [itemRef(draft)] })]));
    },
    UpdateItem(box, request) {
      const body = request.Body ?? {};
      const change = (Array.isArray(body.ItemChanges) ? body.ItemChanges[0] : undefined) as
        { ItemId?: { Id?: unknown; ChangeKey?: unknown }; Updates?: unknown } | undefined;
      const raw = change?.ItemId?.Id;
      const m = typeof raw === 'string' ? box.messages.get(toRestId(raw)) : undefined;
      if (!m) return json(responseMessages([failureItem('ErrorItemNotFound')]));
      if (typeof change?.ItemId?.ChangeKey === 'string' && change.ItemId.ChangeKey !== m.changeKey)
        return json(responseMessages([failureItem('ErrorIrresolvableConflict')]));
      const updates = Array.isArray(change?.Updates) ? (change.Updates as Array<Record<string, unknown>>) : [];
      let next = { ...m };
      for (const u of updates) {
        const field = (u.Path as { FieldURI?: unknown } | undefined)?.FieldURI;
        const item = (u.Item ?? {}) as Record<string, unknown>;
        if (field === 'Flag') {
          if (flagOutcome) {
            const outcome = flagOutcome;
            flagOutcome = null;
            if (outcome === 'offline') return json({ error: { code: 'ErrorServerBusy' } }, 503);
            if (outcome === 'ignored') return json(responseMessages([success({ Items: [itemRef(m)] })]));
            return json(
              responseMessages([failureItem(outcome === 'gone' ? 'ErrorItemNotFound' : 'ErrorAccessDenied')]),
            );
          }
          const status = (item.Flag as { FlagStatus?: unknown } | undefined)?.FlagStatus;
          next.flag = {
            flagStatus: status === 'Flagged' ? 'flagged' : status === 'Complete' ? 'complete' : 'notFlagged',
          };
          continue;
        }
        // Every other field is a draft field: a message that is not a draft is never changed.
        if (!m.isDraft) return json(responseMessages([failureItem('ErrorInvalidRequest')]));
        if (field === 'ToRecipients') next.toRecipients = fromWire(item.ToRecipients);
        else if (field === 'CcRecipients') next.ccRecipients = fromWire(item.CcRecipients);
        else if (field === 'BccRecipients') next.bccRecipients = fromWire(item.BccRecipients);
        else if (field === 'Subject' && typeof item.Subject === 'string') next.subject = item.Subject;
        else if (field === 'Body') next.body = bodyOf(item.Body) ?? next.body;
        else return json(responseMessages([failureItem('ErrorInvalidPropertySet')]));
      }
      next = bump(next);
      // As the real app (2026-12-06): `SendAndSaveCopy` sends the draft, and the answer has `Items: null`.
      if (body.MessageDisposition === 'SendAndSaveCopy') {
        sends.set(box.email, (sends.get(box.email) ?? 0) + 1);
        if (!m.isDraft) return json(responseMessages([failureItem('ErrorInvalidRequest')]));
        box.messages.delete(m.id);
        const sentMessage: GraphMessage = {
          ...next,
          id: `${m.id}-sent`,
          changeKey: `ck-${m.id}-sent`,
          parentFolderId: roleId(box, 'sentitems'),
          isDraft: false,
          sentDateTime: new Date(now()).toISOString(),
        };
        if (sentVisible) box.messages.set(sentMessage.id, sentMessage);
        const files = box.attachments.get(m.id);
        if (files) box.attachments.set(sentMessage.id, files);
        sentBox.set(box.email, [...(sentBox.get(box.email) ?? []), sentMessage]);
        wrote(box, `UpdateItem ${m.id} SendAndSaveCopy`);
        return json(responseMessages([success({ Items: null, ConflictResults: { Count: 0 } })]));
      }
      box.messages.set(m.id, next);
      wrote(box, `UpdateItem ${m.id} ${updates.map((u) => (u.Path as { FieldURI?: string })?.FieldURI).join(',')}`);
      return json(responseMessages([success({ Items: [itemRef(next)] })]));
    },
    CreateAttachment(box, request) {
      const body = request.Body ?? {};
      const raw = (body.ParentItemId as { Id?: unknown } | undefined)?.Id;
      const m = typeof raw === 'string' ? box.messages.get(toRestId(raw)) : undefined;
      const a = (Array.isArray(body.Attachments) ? body.Attachments[0] : undefined) as
        Record<string, unknown> | undefined;
      if (!m || !m.isDraft || !a || typeof a.Content !== 'string')
        return json(responseMessages([failureItem('ErrorItemNotFound')]));
      const bytes = Buffer.from(a.Content, 'base64');
      const id = `${m.id}-att-${++serial}`;
      box.attachments.set(m.id, [
        ...(box.attachments.get(m.id) ?? []),
        {
          meta: {
            id,
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: typeof a.Name === 'string' ? a.Name : 'file',
            contentType: typeof a.ContentType === 'string' ? a.ContentType : 'application/octet-stream',
            size: bytes.length,
            isInline: false,
          },
          bytes,
        },
      ]);
      box.messages.set(m.id, bump({ ...m, hasAttachments: true }));
      wrote(box, `CreateAttachment ${m.id}`);
      return json(responseMessages([success({ Attachments: [{ AttachmentId: { Id: toEwsId(id) } }] })]));
    },
    DeleteAttachment(box, request) {
      const raw = ((request.Body ?? {}).AttachmentIds as Array<{ Id?: unknown }> | undefined)?.[0]?.Id;
      const id = typeof raw === 'string' ? toRestId(raw) : '';
      for (const [messageId, list] of box.attachments) {
        if (!list.some((a) => a.meta.id === id)) continue;
        const m = box.messages.get(messageId);
        if (!m?.isDraft) return json(responseMessages([failureItem('ErrorInvalidRequest')]));
        box.attachments.set(
          messageId,
          list.filter((a) => a.meta.id !== id),
        );
        box.messages.set(messageId, bump(m));
        wrote(box, `DeleteAttachment ${messageId}`);
        return json(responseMessages([success({})]));
      }
      return json(responseMessages([failureItem('ErrorItemNotFound')]));
    },
    DeleteItem(box, request) {
      const body = request.Body ?? {};
      const raw = (body.ItemIds as Array<{ Id?: unknown }> | undefined)?.[0]?.Id;
      const m = typeof raw === 'string' ? box.messages.get(toRestId(raw)) : undefined;
      if (body.DeleteType !== 'MoveToDeletedItems') return json(responseMessages([failureItem('ErrorInvalidRequest')]));
      if (!m) return json(responseMessages([failureItem('ErrorItemNotFound')]));
      // A move gives the item a new id, as Exchange ids change with the folder.
      box.messages.delete(m.id);
      const moved = { ...bump(m), id: `${m.id}-deleted`, parentFolderId: roleId(box, 'deleteditems') };
      box.messages.set(moved.id, moved);
      wrote(box, `DeleteItem ${m.id}`);
      return json(responseMessages([success({})]));
    },
    // As the real app (2026-12-06): `SendItem` answers 500 and sends nothing.
    SendItem() {
      return { status: 500, type: 'text/plain', body: 'The action is not available.' };
    },
  };

  const route: FixtureRoute = ({ provider, app, method, path, headers, body }) => {
    if (provider !== 'microsoft' || app !== 'mail') return undefined;
    const url = new URL(path, 'http://fixture.invalid');
    const host = String(headers.host ?? '');
    const toSignIn: FixtureReply = {
      status: 302,
      headers: { location: `http://${host.replace(/^[^.]+\./, 'signin.')}/signin` },
      body: '',
    };
    const accounts = o.accounts();
    if (method === 'GET' && url.pathname === '/') {
      calls.push('GET /');
      return { status: 302, headers: { location: `/mail/${url.search}` }, body: '' };
    }
    if (method === 'GET' && (url.pathname === '/mail/' || url.pathname === '/mail')) {
      calls.push(`GET ${url.pathname}`);
      const hint = url.searchParams.get('login_hint');
      if (hint !== null) hinted += 1;
      const account = hint === null ? accounts.at(-1) : accounts.find((a) => key(a.email) === key(hint));
      if (!account) return toSignIn;
      if (isMalformed('page', account.email)) return html('<!doctype html><title>Outlook</title><div>Changed</div>');
      return html(appPage(account));
    }
    if (method === 'POST' && url.pathname === '/owa/service.svc') {
      const action = url.searchParams.get('action') ?? '';
      calls.push(`POST ${action}`);
      const auth = String(headers.authorization ?? '');
      const email = [...tokens.entries()].find(([, token]) => auth === `Bearer ${token}`)?.[0];
      if (!email || !accounts.some((a) => key(a.email) === email))
        return json({ error: { code: 'InvalidAuthenticationToken' } }, 401);
      if (String(headers.action ?? '') !== action) return json({ error: { code: 'ErrorInvalidRequest' } }, 400);
      actions.set(email, [...(actions.get(email) ?? []), action]);
      if (throttle !== null) {
        const seconds = throttle;
        throttle = null;
        return json({ error: { code: 'ErrorServerBusy' } }, 429, { 'retry-after': String(seconds) });
      }
      if (failure !== null) return json({ error: { code: 'failure' } }, failure);
      let request: { Body?: Record<string, unknown> };
      try {
        const posted = headers['x-owa-urlpostdata'];
        request = JSON.parse(typeof posted === 'string' ? decodeURIComponent(posted) : body) as typeof request;
      } catch {
        return json({ error: { code: 'ErrorInvalidRequest' } }, 400);
      }
      const box = mailboxOf(email);
      const handler = o.actions?.[action] ?? readActions[action] ?? writeActions[action];
      if (!handler) return json({ error: { code: 'ErrorInvalidRequest' } }, 400);
      return handler(box, request) ?? json({ error: { code: 'ErrorInvalidRequest' } }, 400);
    }
    calls.push(`${method} ${url.pathname}`);
    return { status: 404, body: 'not found' };
  };

  return {
    route,
    calls: () => [...calls],
    actionsOf: (email) => [...(actions.get(key(email)) ?? [])],
    stateChanges: () => stateChanges,
    writes: (email) => [...(writes.get(key(email)) ?? [])],
    sendCalls: (email) => sends.get(key(email)) ?? 0,
    sent: (email) => [...(sentBox.get(key(email)) ?? [])],
    setSentVisible: (visible) => void (sentVisible = visible),
    setFlagOutcome: (outcome) => void (flagOutcome = outcome),
    hintedLoads: () => hinted,
    changed: () => {
      stateChanges += 1;
      o.onStateChange?.();
    },
    mailbox: mailboxOf,
    message: (email, id) => mailboxOf(email).messages.get(id),
    refuseConversation: (conversationId, times) => {
      refusedConversations.set(conversationId, times);
    },
    changeMessageForm: (messageId) => {
      changedMessages.add(messageId);
    },
    refuseFolder: (folderId, times) => {
      refusedFolders.set(folderId, times);
    },
    heal: () => {
      refusedConversations.clear();
      refusedFolders.clear();
      changedMessages.clear();
    },
    setMalformed: (kind, email) => {
      malformed.clear();
      if (kind) malformed.set(email ? key(email) : '*', kind);
    },
    throttleOnce: (seconds) => void (throttle = seconds),
    setFailure: (status) => void (failure = status),
    add(email, a) {
      const box = mailboxOf(email);
      const folder = folderOf(box, a.folder);
      const at = new Date(a.receivedMs ?? now()).toISOString();
      box.messages.set(a.id, {
        id: a.id,
        changeKey: `ck-${a.id}-1`,
        conversationId: a.conversationId ?? `conv-${a.id}`,
        internetMessageId: `<${a.id}@fixture.example>`,
        parentFolderId: folder.id,
        subject: a.subject,
        bodyPreview: a.subject,
        body: { contentType: 'html', content: `<p>${escapeHtml(a.subject)}</p>` },
        receivedDateTime: at,
        sentDateTime: at,
        isRead: false,
        isDraft: false,
        flag: { flagStatus: 'notFlagged' },
        categories: [],
        webLink: null,
        from: person('dee@example.com', 'Dee Work'),
        sender: person('dee@example.com', 'Dee Work'),
        toRecipients: [person(box.email, 'Fixture User')],
        ccRecipients: [],
        bccRecipients: [],
        replyTo: [],
        internetMessageHeaders: [],
        hasAttachments: false,
      });
    },
    move(email, id, folder, newId) {
      const box = mailboxOf(email);
      const m = box.messages.get(id);
      if (!m) throw new Error('owa-fixture-unknown-message');
      // A move of the real Outlook web app can give the message a new id (review 14.1, finding 4).
      if (newId !== undefined) box.messages.delete(id);
      const to = newId ?? id;
      box.messages.set(to, { ...m, id: to, parentFolderId: folderOf(box, folder).id, changeKey: `${m.changeKey}+` });
    },
    destroy(email, id) {
      mailboxOf(email).messages.delete(id);
    },
  };
}

/** True for a read action of the fixture. */
export const isOwaFixtureReadAction = (action: string): boolean => READ_ACTIONS.has(action);
