/**
 * The write proofs of the real-account check runner (add-browser-session-sources task 12.3, tasks 15.5 and 15.7). A
 * write runs only with `--write <approved recipients file>`, and only to a recipient that the file lists. The runner
 * reads the file and checks the recipient before it starts Chrome, and checks it again before each dispatch. A
 * recipient that the file does not list is refused with exit code 2, before any dispatch.
 *
 * The approved recipients file is JSON with 1 list for each recipient kind:
 *
 *   { "email": ["owner+check@example.com"], "slack": ["C0123ABCD"], "whatsapp": ["+15550001111"] }
 *
 * - `email`: addresses for the Gmail and Outlook Mail proofs.
 * - `slack`: conversation ids (`C…`, `D…`, `G…`) for the Slack proof.
 * - `whatsapp`: numbers for the WhatsApp proof. Brief creates no WhatsApp group (owner decision 2026-12-06).
 *
 * `--to <recipient>` chooses 1 listed recipient; without it the proof uses the first of its kind. Each proof uses the
 * source's own write adapter, which has its own read-back before dispatch and its own confirmation after it.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { z } from 'zod';
import { systemClock } from '../../../src/shared/node/browser-session/clock';
import { fileNodeId } from '../../../src/shared/node/fileNodeId';
import type { SlackSendExecution } from '../../../src/shared/web/slackSend';
import { createGmailBrowserWriter } from '../../../src/connectors/gmail/browser/writer';
import { createGmailBrowserClient } from '../../../src/connectors/gmail/browser/client';
import { GmailWriteNotStartedError } from '../../../src/connectors/gmail/draft-writer';
import { createGmailBrowserStarWriter } from '../../../src/connectors/gmail/browser/starWriter';
import { createOutlookBrowserWriter } from '../../../src/connectors/outlook-mail/browser/writer';
import { createOwaAppSession, OWA_REQUEST_HEADER } from '../../../src/connectors/outlook-mail/browser/app';
import { toRestId } from '../../../src/connectors/outlook-mail/browser/client';
import { OutlookWriteNotStartedError } from '../../../src/connectors/outlook-mail/types';
import { createOutlookBrowserStarWriter } from '../../../src/connectors/outlook-mail/browser/starWriter';
import { createSlackBrowserWriteClient } from '../../../src/connectors/slack/browser/writeClient';
import { createWhatsappBrowserClient } from '../../../src/connectors/whatsapp/browser/client';
import {
  createWhatsappBrowserPort,
  type WhatsappDispatchEvidence,
} from '../../../src/connectors/whatsapp/browser/port';
import {
  buildBriefReactionRequest,
  type BriefSendRequest,
  type WhatsappHelperOutcome,
} from '../../../src/connectors/whatsapp/send-protocol';
import { CheckRefusedError } from './refusal';
import { appleMailWriteProof } from './apple';
import { SOURCE_CHECKS, type CheckAccount, type CheckSourceKind, type SourceRun } from './sources';

export type RecipientKind = 'email' | 'slack' | 'whatsapp';

/** The recipient kind of each source that has a write proof. The other sources have none. */
export const WRITE_RECIPIENT_KIND: Readonly<Partial<Record<CheckSourceKind, RecipientKind>>> = {
  gmail: 'email',
  'outlook-mail': 'email',
  'apple-mail': 'email',
  slack: 'slack',
  whatsapp: 'whatsapp',
};

const RECIPIENTS_FILE = z
  .object({
    email: z.array(z.string()).optional(),
    slack: z.array(z.string()).optional(),
    whatsapp: z.array(z.string()).optional(),
  })
  .strict();

/** The comparable form of a recipient, or null when it is not a recipient of that kind. */
export function normalizeRecipient(kind: RecipientKind, value: string): string | null {
  const v = value.trim();
  switch (kind) {
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v.toLowerCase() : null;
    case 'slack':
      return /^[CDG][A-Z0-9]{2,}$/.test(v) ? v : null;
    case 'whatsapp': {
      const digits = v.replace(/[\s()-]/g, '').replace(/^\+/, '');
      return /^[1-9]\d{5,14}$/.test(digits) ? digits : null;
    }
  }
}

/** The approved recipients and the one recipient of this run. Values stay in memory. */
export interface WritePlan {
  kind: RecipientKind;
  recipient: string;
  approved: readonly string[];
  /** Throws `CheckRefusedError` for a recipient that the file does not list. Call it before each dispatch. */
  approve(value: string): string;
}

/** Reads the recipients file and chooses the recipient. Every failure is a refusal (exit code 2). */
export function prepareWrite(source: string | null, file: string, to: string | null): WritePlan {
  const kind =
    source && Object.hasOwn(WRITE_RECIPIENT_KIND, source) ? WRITE_RECIPIENT_KIND[source as CheckSourceKind] : undefined;
  if (!kind)
    throw new CheckRefusedError(
      '--write needs a source with a write proof: gmail, outlook-mail, apple-mail, slack or whatsapp',
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    throw new CheckRefusedError('--write needs a readable approved recipients file in JSON');
  }
  const lists = RECIPIENTS_FILE.safeParse(parsed);
  if (!lists.success) throw new CheckRefusedError('the approved recipients file has another form');
  const approved: string[] = [];
  for (const value of lists.data[kind] ?? []) {
    const normal = normalizeRecipient(kind, value);
    if (normal === null) throw new CheckRefusedError(`the approved recipients file has an invalid ${kind} recipient`);
    if (!approved.includes(normal)) approved.push(normal);
  }
  if (approved.length === 0) throw new CheckRefusedError(`the approved recipients file lists no ${kind} recipient`);
  const approve = (value: string): string => {
    const normal = normalizeRecipient(kind, value);
    if (normal === null || !approved.includes(normal))
      throw new CheckRefusedError('the recipient is not in the approved recipients file; nothing was sent');
    return normal;
  };
  return { kind, recipient: approve(to ?? approved[0]!), approved, approve };
}

/** A write adapter answered with a definite refusal or an unknown outcome. Its code is a fixed label. */
class WriteOutcomeError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'WriteOutcomeError';
  }
}

const label = (value: string): string => (/^[A-Za-z][\w.-]{0,63}$/.test(value) ? value : 'unknown');

export type WriteProof = (page: Page, account: CheckAccount, run: SourceRun, plan: WritePlan) => Promise<void>;

/** Runs in the page: the inbox's unread count in Gmail's page title (`Inbox (12) - …`), or null. A count only. */
const GMAIL_UNREAD_IN_TITLE =
  '(() => { const m = /\\((\\d[\\d,.\\u00a0]*)\\)/.exec(document.title); return m ? Number(m[1].replace(/[^\\d]/g, "")) : null; })()';
/** Runs in the page: the count beside Drafts in Gmail's navigation, or null. A count only. */
const GMAIL_DRAFTS_COUNT =
  '(() => { const a = document.querySelector(\'a[href$="#drafts"]\'); if (!a) return null; const m = /(\\d[\\d,.]*)/.exec((a.parentElement && a.parentElement.parentElement && a.parentElement.parentElement.textContent) || ""); return m ? Number(m[1].replace(/[^\\d]/g, "")) : 0; })()';

/** The inbox unread count and the drafts count of the Gmail page, after it shows the inbox. */
async function gmailCounts(page: Page): Promise<{ unread: number | null; drafts: number | null }> {
  await page.evaluate('location.hash = "#inbox"').catch(() => undefined);
  await page.waitForTimeout(4_000).catch(() => undefined);
  const unread = (await page.evaluate(GMAIL_UNREAD_IN_TITLE).catch(() => null)) as number | null;
  const drafts = (await page.evaluate(GMAIL_DRAFTS_COUNT).catch(() => null)) as number | null;
  return { unread, drafts };
}

/** The test threads that `reply-quoted` tries at most, newest first. */
const REPLY_QUOTED_CANDIDATES = 6;

const gmailProof: WriteProof = async (page, account, run, plan) => {
  const writer = createGmailBrowserWriter(page, {
    origins: run.origins,
    clock: systemClock,
    confirmTimeoutMs: 60_000,
    signal: run.signal,
    ...(account.address ? { account: account.address } : {}),
  });
  const stars = createGmailBrowserStarWriter(page, {
    origins: run.origins,
    clock: systemClock,
    ...(account.address ? { account: account.address } : {}),
  });
  const ops = writeOps();
  const subject = `Brief check ${new Date(run.now()).toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  const fields = (to: string, body: string, s = subject) => ({
    to: [to],
    cc: [],
    bcc: [],
    subject: s,
    body,
    text: body,
    html: `<p>${body}</p>`,
  });
  // The counts come from the account's app page before any write.
  await page.goto(SOURCE_CHECKS.gmail.entry(account, run.origins), { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6_000).catch(() => undefined);
  const before = await gmailCounts(page);
  /** Exactly the approved recipient, read back from the stored draft, or a refusal before any send. */
  const onlyApproved = async (draftId: string): Promise<true> => {
    const held = await writer.getDraft(draftId);
    if (held === 'gone') throw new WriteOutcomeError('draft-gone');
    const to = held.to.map((a) => plan.approve(a));
    if (to.length !== 1 || to[0] !== plan.recipient || held.cc.length > 0 || held.bcc.length > 0)
      throw new CheckRefusedError('the draft has another recipient than the approved one; nothing was sent');
    return true;
  };
  /** The attempt's own recipients: the send compares the form with these, not with what the draft holds now. */
  const approvedOnly = () => ({ to: [plan.approve(plan.recipient)], cc: [] as string[], bcc: [] as string[] });
  if (ops.has('drafts')) {
    const draft = await run.op('draft_create', () =>
      writer.createDraft(fields(plan.approve(plan.recipient), 'A draft of the Brief check.')),
    );
    if (draft) {
      await run.op('draft_update', () =>
        writer.updateDraft(draft.draftId, fields(plan.approve(plan.recipient), 'A changed draft of the Brief check.')),
      );
      // A file on the draft: made in its own temporary folder and removed after the save.
      const dir = mkdtempSync(join(tmpdir(), 'brief-check-file-'));
      try {
        const path = join(dir, 'brief-check.txt');
        writeFileSync(path, 'A file of the Brief check.\n', { mode: 0o600 });
        const attached = await run.op('draft_attach', () =>
          writer.updateDraft(draft.draftId, {
            ...fields(plan.approve(plan.recipient), 'A draft of the Brief check with a file.'),
            attachPaths: [path],
          }),
        );
        const withFile =
          attached &&
          (await run.op('draft_attach_read', async () => {
            const held = await writer.getDraft(draft.draftId);
            if (held === 'gone' || held.attachments.length !== 1 || held.attachments[0]!.size !== statSync(path).size)
              throw new WriteOutcomeError('draft-files-mismatch');
            return true;
          }));
        if (withFile) run.tally.set('draft_files', 1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      await run.op('draft_discard', async () => {
        await writer.deleteDraft(draft.draftId);
        if ((await writer.getDraft(draft.draftId)) !== 'gone') throw new WriteOutcomeError('draft-still-held');
      });
    }
  }
  let sentId: string | null = null;
  if (ops.has('send')) {
    const toSend = await run.op('send_draft', () =>
      writer.createDraft(fields(plan.approve(plan.recipient), 'A message of the Brief check.')),
    );
    const checked = toSend ? await run.op('send_recipients', () => onlyApproved(toSend.draftId)) : undefined;
    let notStarted = !checked;
    const sent =
      toSend && checked
        ? await run.op('send', () =>
            writer.sendDraft(toSend.draftId, approvedOnly()).catch((error: unknown) => {
              notStarted = error instanceof GmailWriteNotStartedError;
              throw error;
            }),
          )
        : undefined;
    if (sent) {
      run.tally.add('writes_dispatched');
      sentId = sent.messageId;
      const read = await run.op('send_in_sent', () => writer.readSentMessage(sent.messageId));
      run.tally.set('send_confirmed_in_sent', read !== undefined && read !== 'gone' && read.labelIds.includes('SENT'));
    } else if (toSend && notStarted) {
      // Not dispatched: the draft that this run made is removed. An unknown outcome leaves it as it is.
      await run.op('send_draft_discard', () => writer.deleteDraft(toSend.draftId));
    }
  }
  // `last-sent`: the newest test message that an earlier proof run sent, found by its fixed text in Sent. Reads only.
  if (!sentId && ops.has('last-sent')) {
    const found = await run.op('last_sent', async () => {
      const client = createGmailBrowserClient(page, {
        origins: run.origins,
        pacer: run.pacer('google'),
        signal: run.signal,
        ...(account.address ? { account: account.address } : {}),
      });
      const listed = await client.listSourceMessages('in:sent subject:(Brief check) newer_than:1d');
      for (const id of listed.ids) {
        const m = await client.getSourceMessage(id);
        if (m.labelIds?.includes('SENT') && (m.snippet ?? '').includes('A message of the Brief check')) return id;
      }
      throw new WriteOutcomeError('no-sent-test-message');
    });
    if (found) sentId = found;
  }
  // The star comes first: its thread view then holds this 1 message only.
  if (sentId && ops.has('star')) {
    const star = (starred: boolean) => async () => {
      const result = await stars.write({ nativeMessageId: sentId }, starred, run.signal);
      if (!result.ok) throw new WriteOutcomeError(label(result.failure));
      return true;
    };
    if (await run.op('star', star(true))) await run.op('unstar', star(false));
  }
  if (sentId && (ops.has('reply') || ops.has('reply-draft'))) {
    const to = plan.approve(plan.recipient);
    const reply = await run.op('reply_draft', () =>
      writer.replyDraft(sentId, fields(to, 'A reply of the Brief check.', `Re: ${subject}`)),
    );
    const checked = reply ? await run.op('reply_recipients', () => onlyApproved(reply.draftId)) : undefined;
    // `reply-draft` only: the reply draft is checked and removed, and nothing is sent.
    let notStarted = !checked || ops.has('reply-draft');
    const replied =
      reply && checked && !ops.has('reply-draft')
        ? await run.op('reply', () =>
            writer.sendDraft(reply.draftId, approvedOnly()).catch((error: unknown) => {
              notStarted = error instanceof GmailWriteNotStartedError;
              throw error;
            }),
          )
        : undefined;
    if (replied) run.tally.add('writes_dispatched');
    else if (reply && notStarted) await run.op('reply_draft_discard', () => writer.deleteDraft(reply.draftId));
  }
  // `reply-quoted`: 1 reply with a quotation and a list in the newest test thread of an earlier proof run. Since the
  // owner decision of 2026-12-08 a thread with unread mail is not refused: Gmail's thread view marks it read. The
  // stored draft must hold Brief's HTML exactly before the send.
  if (ops.has('reply-quoted')) {
    await run.op('reply_quoted', async () => {
      const client = createGmailBrowserClient(page, {
        origins: run.origins,
        pacer: run.pacer('google'),
        signal: run.signal,
        ...(account.address ? { account: account.address } : {}),
      });
      const listed = await client.listSourceMessages('in:sent subject:(Brief check)');
      const to = plan.approve(plan.recipient);
      const html =
        '<p>A quoted reply of the Brief check.</p>\n<ul>\n<li>A list item of the Brief check</li>\n</ul>\n<blockquote>\n<p>A quotation of the Brief check.</p>\n</blockquote>';
      const text =
        'A quoted reply of the Brief check.\n\n- A list item of the Brief check\n\n> A quotation of the Brief check.';
      for (const id of listed.ids.slice(0, REPLY_QUOTED_CANDIDATES)) {
        const message = await client.getSourceMessage(id);
        if (!message.labelIds?.includes('SENT') || !(message.snippet ?? '').includes('of the Brief check')) continue;
        const reply = await writer.replyDraft(id, {
          ...fields(to, text, `Re: Brief check`),
          text,
          body: text,
          html,
        });
        const recipientsOk = await onlyApproved(reply.draftId);
        run.tally.set('reply_quoted_recipients_ok', recipientsOk);
        const held = await writer.getDraft(reply.draftId);
        const exact = held !== 'gone' && held.bodyHtml === html;
        run.tally.set('reply_quoted_html_exact', exact);
        if (!exact) {
          await writer.deleteDraft(reply.draftId);
          throw new WriteOutcomeError('reply-html-changed');
        }
        const sent = await writer.sendDraft(reply.draftId, approvedOnly());
        run.tally.add('writes_dispatched');
        const read = await writer.readSentMessage(sent.messageId);
        run.tally.set(
          'reply_quoted_confirmed_in_sent',
          read !== undefined && read !== 'gone' && read.labelIds.includes('SENT'),
        );
        return true;
      }
      throw new WriteOutcomeError('no-test-thread');
    });
  }
  const after = await gmailCounts(page);
  if (before.unread !== null) run.tally.set('inbox_unread_before', before.unread);
  if (after.unread !== null) run.tally.set('inbox_unread_after', after.unread);
  if (before.unread !== null && after.unread !== null)
    run.tally.set('inbox_unread_not_lower', after.unread >= before.unread);
  if (before.drafts !== null) run.tally.set('drafts_before', before.drafts);
  if (after.drafts !== null) run.tally.set('drafts_after', after.drafts);
};

/**
 * The write operations of a proof run: `drafts`, `send`, `reply` and `star` (all by default). `BRIEF_CHECK_WRITE_OPS`
 * (a comma list) runs fewer, for example `send,star` on a second account. `reply-draft` makes, checks and removes a
 * reply draft without a send. `last-sent` uses the newest test message that an earlier run sent. `reply-quoted` sends 1
 * reply with a quotation in the newest earlier test thread (Gmail only). Gmail's thread view marks that thread read.
 * `cleanup` removes the drafts with today's fixed subject that an earlier run left (Outlook only).
 */
function writeOps(): ReadonlySet<string> {
  const value = process.env.BRIEF_CHECK_WRITE_OPS;
  return new Set((value ? value.split(',') : ['drafts', 'send', 'reply', 'star']).map((v) => v.trim()));
}

/** The unread count of the inbox and the item count of Drafts, from 1 `FindFolder` call of the Outlook web app. */
async function outlookCounts(
  page: Page,
  run: SourceRun,
  address: string,
): Promise<{ unread: number | null; drafts: number | null }> {
  const app = createOwaAppSession(page, {
    origins: run.origins,
    pacer: run.pacer('microsoft'),
    signal: run.signal,
    account: address,
    assertCall: (method, path) => {
      const url = new URL(path, 'http://outlook.invalid');
      const action = url.searchParams.get('action');
      if (!(method === 'GET' && url.pathname === '/mail/') && action !== 'FindFolder')
        throw new Error('outlook-call-not-allowed');
    },
  });
  try {
    const answer = await app.service('FindFolder', {
      __type: 'FindFolderJsonRequest:#Exchange',
      Header: OWA_REQUEST_HEADER,
      Body: {
        __type: 'FindFolderRequest:#Exchange',
        FolderShape: {
          __type: 'FolderResponseShape:#Exchange',
          BaseShape: 'Default',
          AdditionalProperties: ['DistinguishedFolderId', 'UnreadCount', 'TotalCount'].map((FieldURI) => ({
            __type: 'PropertyUri:#Exchange',
            FieldURI,
          })),
        },
        ParentFolderIds: [{ __type: 'DistinguishedFolderId:#Exchange', Id: 'msgfolderroot' }],
        Traversal: 'Deep',
        Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 500 },
      },
    });
    const folders = (
      answer.json as {
        Body?: { ResponseMessages?: { Items?: Array<{ RootFolder?: { Folders?: Array<Record<string, unknown>> } }> } };
      }
    )?.Body?.ResponseMessages?.Items?.[0]?.RootFolder?.Folders;
    const role = (name: string) => folders?.find((f) => f.DistinguishedFolderId === name);
    const count = (value: unknown) => (typeof value === 'number' ? value : null);
    return { unread: count(role('inbox')?.UnreadCount), drafts: count(role('drafts')?.TotalCount) };
  } catch {
    return { unread: null, drafts: null };
  }
}

/**
 * The REST ids of the items in a folder (Drafts or Sent Items) whose subject is a proof run's fixed subject of today,
 * newest first. 1 `FindItem` call.
 */
async function outlookTestItemIds(
  page: Page,
  run: SourceRun,
  address: string,
  folder: 'drafts' | 'sentitems',
): Promise<string[]> {
  const app = createOwaAppSession(page, {
    origins: run.origins,
    pacer: run.pacer('microsoft'),
    signal: run.signal,
    account: address,
    assertCall: (method, path) => {
      const url = new URL(path, 'http://outlook.invalid');
      if (!(method === 'GET' && url.pathname === '/mail/') && url.searchParams.get('action') !== 'FindItem')
        throw new Error('outlook-call-not-allowed');
    },
  });
  const answer = await app.service('FindItem', {
    __type: 'FindItemJsonRequest:#Exchange',
    Header: OWA_REQUEST_HEADER,
    Body: {
      __type: 'FindItemRequest:#Exchange',
      ItemShape: {
        __type: 'ItemResponseShape:#Exchange',
        BaseShape: 'IdOnly',
        AdditionalProperties: [{ __type: 'PropertyUri:#Exchange', FieldURI: 'Subject' }],
      },
      ParentFolderIds: [{ __type: 'DistinguishedFolderId:#Exchange', Id: folder }],
      Traversal: 'Shallow',
      Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 100 },
      SortOrder: [
        {
          __type: 'SortResults:#Exchange',
          Order: 'Descending',
          Path: { __type: 'PropertyUri:#Exchange', FieldURI: 'DateTimeCreated' },
        },
      ],
    },
  });
  const items = (
    answer.json as {
      Body?: {
        ResponseMessages?: {
          Items?: Array<{ RootFolder?: { Items?: Array<{ ItemId?: { Id?: string }; Subject?: string }> } }>;
        };
      };
    }
  )?.Body?.ResponseMessages?.Items?.[0]?.RootFolder?.Items;
  if (!Array.isArray(items)) throw new WriteOutcomeError('drafts-unreadable');
  const today = `Brief check ${new Date(run.now()).toISOString().replace(/[-:]/g, '').slice(0, 9)}`;
  return items
    .filter((i) => typeof i.Subject === 'string' && i.Subject.startsWith(today) && typeof i.ItemId?.Id === 'string')
    .map((i) => toRestId(i.ItemId!.Id!));
}

const outlookProof: WriteProof = async (page, account, run, plan) => {
  const address = account.address ?? '';
  const writer = createOutlookBrowserWriter(page, {
    origins: run.origins,
    clock: systemClock,
    confirmTimeoutMs: 60_000,
    account: address,
    signal: run.signal,
  });
  const stars = createOutlookBrowserStarWriter(page, {
    origins: run.origins,
    clock: systemClock,
    account: address,
  });
  const ops = writeOps();
  const subject = `Brief check ${new Date(run.now()).toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  const fields = (to: string, body: string, s = subject) => ({
    to: [to],
    cc: [],
    bcc: [],
    subject: s,
    html: `<p>${body}</p>`,
  });
  const before = await outlookCounts(page, run, address);
  /** Exactly the approved recipient, read back from the stored draft, or a refusal before any send. */
  const onlyApproved = async (id: string): Promise<true> => {
    const held = await writer.message(id);
    if (!held) throw new WriteOutcomeError('draft-gone');
    const of = (list: typeof held.toRecipients) => list.map((r) => r.emailAddress?.address ?? '');
    const to = of(held.toRecipients).map((a) => plan.approve(a));
    if (to.length !== 1 || to[0] !== plan.recipient || held.ccRecipients.length > 0 || held.bccRecipients.length > 0)
      throw new CheckRefusedError('the draft has another recipient than the approved one; nothing was sent');
    return true;
  };
  // `cleanup`: removes the drafts that an earlier proof run of today left, by their fixed subject, and only when
  // their 1 recipient is the approved one. They move to Deleted Items.
  if (ops.has('cleanup')) {
    const ids = await run.op('cleanup_list', () => outlookTestItemIds(page, run, address, 'drafts'));
    for (const id of ids ?? []) {
      const ok = await run.op('cleanup_recipients', () => onlyApproved(id));
      if (ok) await run.op('cleanup_discard', () => writer.discard(id));
      run.tally.add('cleanup_drafts');
    }
  }
  /** The attempt's own recipients: the send compares the form with these, not with what the draft holds now. */
  const approvedOnly = () => ({ to: [plan.approve(plan.recipient)], cc: [] as string[], bcc: [] as string[] });
  if (ops.has('drafts')) {
    const draft = await run.op('draft_create', () =>
      writer.create(fields(plan.approve(plan.recipient), 'A draft of the Brief check.'), null),
    );
    if (draft) {
      await run.op('draft_update', () =>
        writer.update(draft.id, fields(plan.approve(plan.recipient), 'A changed draft of the Brief check.')),
      );
      // A file on the draft: made in its own temporary folder and removed after the save.
      const dir = mkdtempSync(join(tmpdir(), 'brief-check-file-'));
      try {
        const path = join(dir, 'brief-check.txt');
        const bytes = Buffer.from('A file of the Brief check.\n', 'utf8');
        writeFileSync(path, bytes, { mode: 0o600 });
        const attached = await run.op('draft_attach', async () => {
          await writer.addFile(draft.id, {
            id: randomUUID(),
            path,
            name: 'brief-check.txt',
            mimeType: 'text/plain',
            size: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          });
          const files = await writer.attachments(draft.id);
          if (files.length !== 1 || files[0]!.size < bytes.length) throw new WriteOutcomeError('draft-files-mismatch');
          return true;
        });
        if (attached) run.tally.set('draft_files', 1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      await run.op('draft_discard', () => writer.discard(draft.id));
    }
  }
  let sentId: string | null = null;
  if (ops.has('send')) {
    const toSend = await run.op('send_draft', () =>
      writer.create(fields(plan.approve(plan.recipient), 'A message of the Brief check.'), null),
    );
    const checked = toSend ? await run.op('send_recipients', () => onlyApproved(toSend.id)) : undefined;
    let notStarted = !checked;
    const sent =
      toSend && checked
        ? await run.op('send', () =>
            writer.send(toSend.id, approvedOnly()).catch((error: unknown) => {
              notStarted = error instanceof OutlookWriteNotStartedError;
              throw error;
            }),
          )
        : undefined;
    if (sent !== undefined) {
      run.tally.add('writes_dispatched');
      sentId = typeof sent === 'object' ? sent.sentMessageId : null;
      run.tally.set('send_confirmed_in_sent_items', sentId !== null);
    } else if (toSend && notStarted) await run.op('send_draft_discard', () => writer.discard(toSend.id));
  }
  // `last-sent`: the newest test message that an earlier proof run sent, by its fixed subject in Sent Items.
  if (!sentId && ops.has('last-sent')) {
    const ids = await run.op('last_sent', () => outlookTestItemIds(page, run, address, 'sentitems'));
    sentId = ids?.[0] ?? null;
  }
  if (sentId && (ops.has('reply') || ops.has('reply-draft'))) {
    const to = plan.approve(plan.recipient);
    const id = sentId;
    const reply = await run.op('reply_draft', () =>
      writer.create(fields(to, 'A reply of the Brief check.', `Re: ${subject}`), { id, kind: 'reply' }),
    );
    const checked = reply ? await run.op('reply_recipients', () => onlyApproved(reply.id)) : undefined;
    // `reply-draft` only: the reply draft is checked and removed, and nothing is sent.
    let notStarted = !checked || ops.has('reply-draft');
    const replied =
      reply && checked && !ops.has('reply-draft')
        ? await run.op('reply', () =>
            writer.send(reply.id, approvedOnly()).catch((error: unknown) => {
              notStarted = error instanceof OutlookWriteNotStartedError;
              throw error;
            }),
          )
        : undefined;
    if (replied !== undefined) run.tally.add('writes_dispatched');
    else if (reply && notStarted) await run.op('reply_draft_discard', () => writer.discard(reply.id));
  }
  if (sentId && ops.has('star')) {
    const id = sentId;
    const flag = (flagged: boolean) => async () => {
      const result = await stars.write({ nativeMessageId: id }, flagged, run.signal);
      if (!result.ok) throw new WriteOutcomeError(label(result.failure));
      return true;
    };
    if (await run.op('flag', flag(true))) await run.op('unflag', flag(false));
  }
  const after = await outlookCounts(page, run, address);
  if (before.unread !== null) run.tally.set('inbox_unread_before', before.unread);
  if (after.unread !== null) run.tally.set('inbox_unread_after', after.unread);
  if (before.unread !== null && after.unread !== null)
    run.tally.set('inbox_unread_not_lower', after.unread >= before.unread);
  if (before.drafts !== null) run.tally.set('drafts_before', before.drafts);
  if (after.drafts !== null) run.tally.set('drafts_after', after.drafts);
};

/** Slack's built-in Slackbot user: the Slack proof writes only in the DM with it. */
const SLACKBOT = 'USLACKBOT';

/** The text marker of a check message: a fixed text and the time, nothing personal. */
const marker = (now: number, what: string): string =>
  `Brief check ${new Date(now).toISOString().slice(0, 19)}Z ${what}`;

const slackProof: WriteProof = async (page, account, run, plan) => {
  const team = account.team ?? '';
  const self = account.user ?? '';
  const client = createSlackBrowserWriteClient(page, {
    origins: run.origins,
    pacer: run.pacer('slack'),
    signal: run.signal,
    team,
    user: self,
    // Before each write Slack reads the conversation back: only the DM with Slackbot passes, any other refuses.
    acceptConversation: (channel) => channel.is_im === true && channel.user === SLACKBOT,
  });
  const execution = (conversation: string, parent: string | null, text: string): SlackSendExecution => {
    const now = run.now();
    return {
      id: randomUUID(),
      accountId: 'brief-check',
      generation: 1,
      teamId: team,
      selfId: self,
      draftId: randomUUID(),
      draftRevision: 1,
      predecessorId: null,
      nativeConversationId: conversation,
      parentId: parent,
      body: text,
      composition: null,
      payload: text,
      payloadDigest: createHash('sha256').update(text).digest('hex'),
      clientMessageId: randomUUID(),
      state: 'dispatching',
      error: null,
      retryAfter: null,
      receipt: null,
      published: false,
      createdAt: now,
      updatedAt: now,
      authorizationId: randomUUID(),
      dispatchedAt: now,
    } as SlackSendExecution;
  };
  const send = (name: string, parent: string | null, text: string) => async () => {
    const attempt = execution(plan.approve(plan.recipient), parent, text);
    const outcome = await client.sendText(attempt, { signal: run.signal });
    if (outcome.state === 'uncertain') {
      // An uncertain send never sends again: 1 bounded read of the conversation learns the outcome.
      run.tally.add('writes_uncertain');
      const status = await client.sendStatus({
        teamId: team,
        selfId: self,
        conversationId: attempt.nativeConversationId,
        threadTs: parent,
        ts: null,
        clientMessageId: attempt.clientMessageId,
        dispatchedAt: attempt.dispatchedAt,
      });
      run.tally.set(`${name}_found_after_uncertain`, status.state === 'confirmed');
    }
    if (outcome.state !== 'acknowledged') throw new WriteOutcomeError(label(outcome.code));
    // The read path sees the message: Slack's history (or the thread) holds it with this send's client message id.
    const seen = await client.sendStatus({
      teamId: team,
      selfId: self,
      conversationId: attempt.nativeConversationId,
      threadTs: parent,
      ts: outcome.receipt.ts,
      clientMessageId: attempt.clientMessageId,
      dispatchedAt: attempt.dispatchedAt,
    });
    run.tally.set(`${name}_seen`, seen.state === 'confirmed');
    return outcome.receipt;
  };
  const posted = await run.op('post', send('post', null, marker(run.now(), 'post')));
  if (!posted) return;
  run.tally.add('writes_dispatched');
  if (await run.op('thread_reply', send('thread_reply', posted.ts, marker(run.now(), 'reply'))))
    run.tally.add('writes_dispatched');
  const react = (action: 'add' | 'remove') => async () => {
    const outcome = await client.react(
      {
        teamId: team,
        selfId: self,
        conversationId: plan.approve(plan.recipient),
        messageTs: posted.ts,
        name: 'white_check_mark',
        action,
        requestId: randomUUID(),
        authorizationId: randomUUID(),
      },
      { signal: run.signal },
    );
    if (outcome.state !== 'confirmed')
      throw new WriteOutcomeError(outcome.state === 'rejected' ? label(outcome.code) : 'uncertain');
    return true;
  };
  if (await run.op('reaction_add', react('add'))) await run.op('reaction_remove', react('remove'));
};

/**
 * The WhatsApp write proof: only in the user's own "message yourself" chat. The approved recipient must be the
 * account's own number; the port then opens the 1 chat that the page marks as the user's own, and only when its chat
 * id is the page's own id. The proof sends 1 text, 1 quoted reply to it and 1 small file, and adds and removes 1
 * reaction on the text. It creates no group: Brief does not create WhatsApp groups (owner decision 2026-12-06). The
 * read path (the read check's client, own chat only) then reads the chat back.
 */
const whatsappProof: WriteProof = async (page, account, run, plan) => {
  const ownJid = `${account.digits ?? ''}@s.whatsapp.net`;
  const jid = (digits: string): string => `${digits}@s.whatsapp.net`;
  const own = (): string => {
    const digits = plan.approve(plan.recipient);
    if (digits !== account.digits) throw new CheckRefusedError('the WhatsApp proof writes only to the own chat');
    return jid(digits);
  };
  own();
  /** The requests of this run, for a status read after an uncertain write (Brief's journal does this in the app). */
  const journal = new Map<string, BriefSendRequest>();
  const dispatches = new Map<string, WhatsappDispatchEvidence>();
  const port = createWhatsappBrowserPort(page, {
    origins: run.origins,
    pacer: run.pacer('whatsapp'),
    signal: run.signal,
    ownJid,
    requestFor: (operationId) => journal.get(operationId.replace(/-status$/, '')) ?? null,
    recordDispatch: (operationId, evidence) => void dispatches.set(operationId, evidence),
    dispatchFor: (operationId) => dispatches.get(operationId.replace(/-status$/, '')) ?? null,
  });
  const reader = createWhatsappBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('whatsapp'),
    signal: run.signal,
    ownJid,
  });
  const base = () => ({
    protocolVersion: 1 as const,
    operationId: randomUUID(),
    authorizationId: randomUUID(),
    accountJid: ownJid,
    storeBinding: 'brief-check',
  });
  const execute = (name: string, request: BriefSendRequest) => async (): Promise<WhatsappHelperOutcome> => {
    journal.set(request.operationId, request);
    const outcome = await port.executeOperation(request, { signal: run.signal });
    if (outcome.state === 'uncertain') {
      // An uncertain write never runs again: 1 status read of the chat learns the outcome.
      run.tally.add('writes_uncertain');
      const status = await port.operationStatus(
        {
          protocolVersion: 1,
          // A new id: the status read then looks for the journal's request in the chat, not in this worker's ledger.
          operationId: `${request.operationId}-status`,
          accountJid: ownJid,
          storeBinding: 'brief-check',
        },
        { signal: run.signal },
      );
      run.tally.set(`${name}_found_after_uncertain`, status.state === 'acknowledged');
    }
    if (outcome.state !== 'acknowledged') throw new WriteOutcomeError(label(outcome.reason ?? outcome.state));
    return outcome;
  };
  /** The own chat's id on the page (a `@lid` id on the real page), learned at the first read-back. */
  let selfChat: string | null = null;
  /** The own chat as the read path reads it: the read check's client opens only the own chat. */
  const readBack = async () => {
    // A reaction does not change the chat's mark in the chat list, and the client does not open again a chat that it
    // read with the same mark a moment ago. Each later read-back revisits the own chat, so it sees the chat as it is now.
    await reader.sync({
      signal: run.signal,
      ...(selfChat ? { revisit: [selfChat] } : {}),
      open: (chat) => chat.self === true && chat.unread !== true,
    });
    const view = reader.view();
    try {
      const chats = (view.pageChats?.() ?? []).filter((chat) => chat.self === true && chat.readAt !== undefined);
      if (chats.length !== 1) throw new WriteOutcomeError('own-chat-unread');
      const chat = chats[0]!.jid;
      selfChat = chat;
      return { messages: view.chatMessages?.(chat) ?? [], reactions: view.reactions(chat) };
    } finally {
      view.close();
    }
  };
  // `BRIEF_CHECK_WRITE_OPS` runs fewer writes: `text` (always), `reply`, `reaction` and `file`. The default is all 4.
  const ops = process.env.BRIEF_CHECK_WRITE_OPS ? writeOps() : new Set(['text', 'reply', 'reaction', 'file']);
  const text = await run.op(
    'text',
    execute('text', { ...base(), kind: 'text', targetJid: own(), text: marker(run.now(), 'post') }),
  );
  if (text) run.tally.add('writes_dispatched');
  const posted = text?.nativeId;
  if (posted && !ops.has('reply') && !ops.has('reaction')) {
    const read = await run.op('read_back', readBack);
    if (read)
      run.tally.set(
        'read_text',
        read.messages.some((m) => m.msg_id === posted && m.from_me === 1),
      );
  } else if (posted) {
    const reply = !ops.has('reply')
      ? undefined
      : await run.op(
          'reply',
          execute('reply', {
            ...base(),
            kind: 'text',
            targetJid: own(),
            text: marker(run.now(), 'reply'),
            quote: { messageId: posted, senderJid: ownJid, chatJid: own() },
          }),
        );
    if (reply) run.tally.add('writes_dispatched');
    const react = (emoji: string) =>
      execute(
        emoji ? 'reaction_add' : 'reaction_remove',
        buildBriefReactionRequest({
          ...base(),
          targetJid: own(),
          reaction: { messageId: posted, senderJid: null, emoji },
        }),
      );
    const mine = (read: Awaited<ReturnType<typeof readBack>>) =>
      read.reactions.some((r) => r.reaction_to_id === posted && r.from_me === 1);
    if (ops.has('reaction') && (await run.op('reaction_add', react('👍')))) {
      const read = await run.op('read_after_add', readBack);
      if (read) run.tally.set('read_reaction_after_add', mine(read));
      if (await run.op('reaction_remove', react(''))) {
        const after = await run.op('read_after_remove', readBack);
        if (after) run.tally.set('read_reaction_after_remove', mine(after));
      }
    }
    // The read path sees the text and the quote of the reply.
    const read = await run.op('read_back', readBack);
    if (read) {
      run.tally.set(
        'read_text',
        read.messages.some((m) => m.msg_id === posted && m.from_me === 1),
      );
      run.tally.set(
        'read_quote',
        !!reply?.nativeId && read.messages.some((m) => m.msg_id === reply.nativeId && m.quoted_msg_id === posted),
      );
    }
  }
  if (!ops.has('file')) return;
  // The file send needs a staged file. It is made in its own temporary folder and removed after the send.
  const dir = mkdtempSync(join(tmpdir(), 'brief-check-file-'));
  try {
    const path = join(dir, 'brief-check.txt');
    const bytes = Buffer.from('A file of the Brief check.\n', 'utf8');
    writeFileSync(path, bytes, { mode: 0o600 });
    const node = statSync(path, { bigint: true });
    const file = {
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      name: 'brief-check.txt',
      mime: 'text/plain',
      presentation: 'document' as const,
      expectedDevice: fileNodeId(node.dev),
      expectedInode: fileNodeId(node.ino),
    };
    const sentFile = await run.op(
      'file',
      execute('file', { ...base(), kind: 'file', targetJid: own(), text: '', file }),
    );
    if (sentFile) run.tally.add('writes_dispatched');
    if (sentFile?.nativeId) {
      const read = await run.op('read_file', readBack);
      if (read)
        run.tally.set(
          'read_file',
          read.messages.some(
            (m) => m.msg_id === sentFile.nativeId && m.media_type === 'document' && m.filename === 'brief-check.txt',
          ),
        );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** The write proof of each source that has one (task 15.5 and 15.7 name them). */
export const WRITE_PROOFS: Readonly<Partial<Record<CheckSourceKind, WriteProof>>> = {
  gmail: gmailProof,
  'outlook-mail': outlookProof,
  'apple-mail': appleMailWriteProof,
  slack: slackProof,
  whatsapp: whatsappProof,
};
