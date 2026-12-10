import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { RenderedEmail } from '../../../shared/node/emailComposeProvider';
import { createGmailComposeProvider } from '../../../main/emailCompose/gmail';
import { GmailSendOutcomeUnknownError, GmailWriteNotStartedError, type GmailDraft } from '../draft-writer';
import { assertGmailWriteCall, createGmailBrowserWriter } from './writer';
import { createGmailWebFixture, type GmailWebFixture } from './__fixtures__/gmailWeb';

const EMAIL = 'fixture-user@gmail.com';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let filesDir: string;
let fixture: GmailWebFixture;
let page: Page;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gmail-writer-'));
  filesDir = mkdtempSync(join(tmpdir(), 'brief-gmail-writer-files-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
  rmSync(filesDir, { recursive: true, force: true });
});

beforeEach(async () => {
  fixture = createGmailWebFixture({ email: EMAIL });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

const writer = (o: { confirmTimeoutMs?: number; observeTimeoutMs?: number } = {}) =>
  createGmailBrowserWriter(page, {
    origins: server.origins('google'),
    clock: systemClock,
    confirmTimeoutMs: o.confirmTimeoutMs ?? 5_000,
    account: EMAIL,
    observeTimeoutMs: o.observeTimeoutMs ?? 10_000,
  });

const fields = (subject: string, extra: Partial<Parameters<ReturnType<typeof writer>['createDraft']>[0]> = {}) => ({
  to: ['ana@example.com'],
  cc: ['cy@example.org'],
  bcc: [],
  subject,
  body: `${subject} body`,
  html: `<p>${subject} body</p>`,
  text: `${subject} body`,
  ...extra,
});

// The compose form makes several saves and reads for 1 write: each test runs longer than the default.
describe('Gmail browser writer: drafts through the compose form', { timeout: 30_000 }, () => {
  it('saves a new draft through the form and confirms it from Gmail, with no request of its own that changes Gmail', async () => {
    const w = writer();
    const ref = await w.createDraft(fields('Plain'));
    expect(ref.draftId).toMatch(/^r-?\d+_ar-?\d+$/);
    const draft = (await w.getDraft(ref.draftId)) as GmailDraft;
    expect(draft).toMatchObject({
      draftId: ref.draftId,
      messageId: ref.messageId,
      to: ['ana@example.com'],
      cc: ['cy@example.org'],
      subject: 'Plain',
      attachments: [],
    });
    expect(draft.bodyHtml).toContain('Plain body');
    expect(fixture.drafts()).toHaveLength(1);
    // Every state change came from the form: draft saves only.
    expect(new Set(fixture.writes())).toEqual(new Set(['draft.save']));
  });

  it('keeps a reply body with a quotation and a list exactly as the paste gave it', async () => {
    // The text form of a quotation and a list ("> ", "- ") is not the editor's own text of the same HTML. A paste that
    // Gmail took must not be typed over as plain text.
    const html =
      '<p>Thursday works for me.</p>\n<ul>\n<li>Room A</li>\n</ul>\n<blockquote>\n<p>Quarterly report</p>\n</blockquote>';
    const text = 'Thursday works for me.\n\n- Room A\n\n> Quarterly report';
    const w = writer();
    const reply = await w.replyDraft('18c0000000000002', fields('Re: Quarterly report', { html, text, body: text }));
    expect(((await w.getDraft(reply.draftId)) as GmailDraft).bodyHtml).toBe(html);
  });

  it('carries exactly the chosen files, and removes them when the user removes every file', async () => {
    const file = join(filesDir, 'notes.txt');
    writeFileSync(file, 'twelve bytes');
    const w = writer();
    const ref = await w.createDraft(fields('With file', { attachPaths: [file] }));
    expect(((await w.getDraft(ref.draftId)) as GmailDraft).attachments).toMatchObject([
      { filename: 'notes.txt', size: 12, mimeType: 'text/plain' },
    ]);
    const updated = await w.updateDraft(ref.draftId, fields('With file', { attachPaths: [] }));
    expect(updated.draftId).toBe(ref.draftId);
    expect(updated.messageId).not.toBe(ref.messageId);
    expect(((await w.getDraft(ref.draftId)) as GmailDraft).attachments).toEqual([]);
    // undefined keeps the draft's files; the subject and recipients change.
    await w.updateDraft(ref.draftId, fields('Kept', { to: ['dee@example.org'], cc: [] }));
    expect((await w.getDraft(ref.draftId)) as GmailDraft).toMatchObject({
      subject: 'Kept',
      to: ['dee@example.org'],
      cc: [],
      attachments: [],
    });
  });

  it('replies in the thread, forwards with the original file, finds a draft by message and deletes it', async () => {
    const w = writer();
    const reply = await w.replyDraft('18c0000000000002', fields('Re: Quarterly report'));
    expect(reply.threadId).toBe('18c0000000000002');
    const held = (await w.getDraft(reply.draftId)) as GmailDraft;
    expect(held).toMatchObject({
      inReplyTo: '<18c0000000000002@fixture.example>',
      to: ['ana@example.com'],
      cc: ['cy@example.org'],
      subject: 'Re: Quarterly report',
    });
    const forward = await w.forwardDraft('18c0000000000002', fields('Fwd: Quarterly report'));
    expect(((await w.getDraft(forward.draftId)) as GmailDraft).attachments).toMatchObject([{ filename: 'report.pdf' }]);
    expect(await w.findDraftByMessageId(reply.messageId)).toBe(reply.draftId);
    // A draft id of the removed Gmail API path is found again by its message; a browser draft id stays (task 17.13).
    expect(await w.currentDraftId!('r-8432', reply.messageId)).toBe(reply.draftId);
    expect(await w.currentDraftId!(reply.draftId, 'ffff')).toBe(reply.draftId);
    await w.deleteDraft(reply.draftId);
    expect(await w.getDraft(reply.draftId)).toBe('gone');
    expect(fixture.writes()).toContain('draft.delete');
  });

  // Value: protects=a forward's content reaches Gmail (the compose service writes it with an update after the forward
  // opens); fails_when=the update types a subject into the forward's card in its thread, which has no subject field;
  // why_new=task 17.1, the Gmail compose spec's Forward with a file stopped as needs-update; seam=none
  it('updates a forward draft in its thread and keeps the subject that Gmail gave it', async () => {
    const w = writer();
    const forward = await w.forwardDraft('18c0000000000004', fields('Fwd: Weekly digest', { to: [], cc: [] }));
    const updated = await w.updateDraft(
      forward.draftId,
      fields('Fwd: Weekly digest', { to: ['carol@example.com'], cc: [], html: '<p>Agenda</p>', text: 'Agenda' }),
    );
    expect(updated.draftId).toBe(forward.draftId);
    expect((await w.getDraft(forward.draftId)) as GmailDraft).toMatchObject({
      to: ['carol@example.com'],
      cc: [],
      subject: 'Fwd: Weekly digest',
    });
  });

  it('gives an unknown save when Gmail does not keep the draft, with 1 development log line without provider text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      fixture.failNextSave();
      const provider = createGmailComposeProvider({
        writerFor: () => writer({ observeTimeoutMs: 3_000 }),
        materialize: async (draft: GmailDraft): Promise<RenderedEmail> => ({
          from: draft.from,
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject,
          html: draft.bodyHtml,
          text: draft.bodyText,
          semanticFingerprint: draft.bodyHtml,
          files: [],
          thread: null,
        }),
        recordObserved: async () => undefined,
        readSentEvidence: async () => null,
        acceptedSentMessageId: async () => null,
      });
      const saved = await provider.saveDraft(
        {
          provider: 'gmail',
          accountId: 'gmail:fixture',
          generation: 1,
          logicalDraftId: 'logical-1',
          operationId: 'save-unknown',
          localRevision: 1,
          binding: null,
          expectedRevision: null,
          message: {
            from: EMAIL,
            to: ['ana@example.com'],
            cc: [],
            bcc: [],
            subject: 'Secret subject',
            html: '<p>x</p>',
            text: 'x',
            semanticFingerprint: 'x',
            files: [],
            thread: null,
          },
        },
        new AbortController().signal,
      );
      expect(saved.kind).toBe('unknown');
      const lines = warn.mock.calls.filter((call) => String(call[0]).includes('[gmail-compose]'));
      expect(lines).toHaveLength(1);
      expect(JSON.stringify(lines)).not.toMatch(/Backend Error|Secret subject|ana@example\.com/);
      expect(JSON.stringify(lines)).toMatch(/Error/);
    } finally {
      warn.mockRestore();
    }
  }, 30_000);
});

// The compose form makes several saves and reads for 1 write: each test runs longer than the default.
describe('Gmail browser writer: send through the compose form', { timeout: 30_000 }, () => {
  for (const layout of ['visible', 'hidden'] as const)
    it(`sends once and confirms from the Sent folder (${layout} layout)`, async () => {
      fixture.setLayout(layout);
      const w = writer();
      const ref = await w.createDraft(fields(`Send ${layout}`));
      const header = ((await w.getDraft(ref.draftId)) as GmailDraft).messageIdHeader;
      const sent = await w.sendDraft(ref.draftId);
      expect(fixture.sendCalls()).toBe(1);
      expect(fixture.message(sent.messageId)?.labelIds).toEqual(['SENT']);
      expect(fixture.message(sent.messageId)?.raw).toContain(`Message-ID: ${header}`);
      expect(await w.readSentMessage(sent.messageId)).toEqual({
        id: sent.messageId,
        labelIds: ['SENT'],
        messageIdHeader: header,
      });
      expect(await w.getDraft(ref.draftId)).toBe('gone');
    });

  it('stops before dispatch when the form shows another recipient', async () => {
    const w = writer();
    const ref = await w.createDraft(fields('Mismatch'));
    fixture.setComposeExtraRecipient('eve@example.net');
    // Each write loads the app again (main gives the page for 1 call), so the form shows the change.
    const error = await writer()
      .sendDraft(ref.draftId)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailWriteNotStartedError);
    expect((error as GmailWriteNotStartedError).code).toBe('browser-extra-recipient');
    expect(fixture.sendCalls()).toBe(0);
  });

  it("compares the form with the attempt's recipients, not with Gmail's draft (review 14.1, finding 7)", async () => {
    const w = writer();
    const ref = await w.createDraft(fields('Attempt'));
    // The attempt that the user sent names another recipient than the draft that Gmail holds now.
    const error = await writer()
      .sendDraft(ref.draftId, { to: ['dee@example.org'], cc: ['cy@example.org'], bcc: [] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailWriteNotStartedError);
    expect((error as GmailWriteNotStartedError).code).toBe('browser-recipient-mismatch');
    expect(fixture.sendCalls()).toBe(0);
    // The same recipients as the attempt: sent once.
    await writer().sendDraft(ref.draftId, { to: ['ana@example.com'], cc: ['cy@example.org'], bcc: [] });
    expect(fixture.sendCalls()).toBe(1);
  });

  it('stops before dispatch when the Send control is disabled', async () => {
    const w = writer();
    const ref = await w.createDraft(fields('Disabled'));
    fixture.setSendDisabled(true);
    const error = await writer()
      .sendDraft(ref.draftId)
      .catch((e: unknown) => e);
    expect((error as GmailWriteNotStartedError).code).toBe('browser-send-disabled');
    expect(fixture.sendCalls()).toBe(0);
  });

  it('gives an unknown outcome without a second dispatch when the Sent folder does not confirm', async () => {
    const w = writer({ confirmTimeoutMs: 1_500 });
    const ref = await w.createDraft(fields('Lost'));
    fixture.setSendOutcome('lost');
    await expect(w.sendDraft(ref.draftId)).rejects.toBeInstanceOf(GmailSendOutcomeUnknownError);
    expect(fixture.sendCalls()).toBe(1);
  });

  it('reports a lost session as not started, with nothing dispatched', async () => {
    const w = writer();
    const ref = await w.createDraft(fields('Signed out'));
    fixture.setSignedIn(false);
    const fresh = writer();
    const error = await fresh.sendDraft(ref.draftId).catch((e: unknown) => e);
    expect((error as GmailWriteNotStartedError).code).toBe('reconnect-needed');
    expect(fixture.sendCalls()).toBe(0);
  });

  it('reaches only the fixture hosts, and its own requests are reads only', async () => {
    const w = writer();
    const ref = await w.createDraft(fields('Scope'));
    await w.sendDraft(ref.draftId);
    expect(new Set(fixture.writes())).toEqual(new Set(['draft.save', 'draft.send']));
    for (const request of server.requests()) expect(request.provider).toBe('google');
    expect(() => assertGmailWriteCall('POST', '/sync/u/0/i/s')).toThrow();
    expect(() => assertGmailWriteCall('GET', '/mail/u/0/?view=om&th=1')).toThrow();
    expect(() => assertGmailWriteCall('POST', '/sync/u/0/i/fd')).not.toThrow();
    expect(() => assertGmailWriteCall('POST', '/sync/u/0/i/bv')).not.toThrow();
    expect(() => assertGmailWriteCall('GET', '/mail/u/0/?ui=2&ik=k&view=att&th=1&attid=0&disp=comp')).not.toThrow();
  });
});

// Value: protects=the owner decision of 2026-12-08: a reply or forward is the user's own action in its thread, so a
// thread with unread mail does not stop it, although Gmail's thread view marks that thread read; fails_when=the
// writer refuses the write with `thread-unread` (the rule of review 14.1, finding 3); why_new=owner decision
// 2026-12-08 replaces the refusal tests; seam=none
describe(
  'Gmail browser writer: compose in a thread with unread mail (owner decision 2026-12-08)',
  { timeout: 30_000 },
  () => {
    it('saves a reply and a forward in a thread with unread mail', async () => {
      expect(fixture.labels('18c0000000000001')).toContain('UNREAD');
      const w = writer();
      const reply = await w.replyDraft('18c0000000000001', fields('Re: Friday'));
      expect(reply.threadId).toBe('18c0000000000001');
      // Gmail's thread view marks the thread read, as the owner accepted.
      expect(fixture.labels('18c0000000000001')).not.toContain('UNREAD');
      const forward = await w.forwardDraft('18c0000000000001', fields('Fwd: Friday'));
      expect(await w.getDraft(forward.draftId)).not.toBe('gone');
      expect(fixture.drafts()).toHaveLength(2);
      expect(fixture.writes()).toContain('draft.save');
    });

    it('updates, sends and deletes reply drafts after unread mail arrives in their thread', async () => {
      const w = writer();
      const reply = await w.replyDraft('18c0000000000002', fields('Re: Quarterly report'));
      const other = await w.replyDraft('18c0000000000002', fields('Re: Quarterly report', { to: ['dee@example.org'] }));
      fixture.add({
        ...fixture.message('18c0000000000003')!,
        id: '18c0000000000009',
        labelIds: ['INBOX', 'UNREAD'],
        internalDate: Date.now(),
      });
      const updated = await writer().updateDraft(reply.draftId, fields('Re: Quarterly report', { cc: [] }));
      expect(updated.draftId).toBe(reply.draftId);
      await writer().sendDraft(reply.draftId);
      expect(fixture.sendCalls()).toBe(1);
      await writer().deleteDraft(other.draftId);
      expect(await writer().getDraft(other.draftId)).toBe('gone');
    });
  },
);

describe('Gmail browser writer: the signed-in identity (review 14.1, finding 2)', { timeout: 30_000 }, () => {
  it('writes nothing when the page shows another identity than the account', async () => {
    let shown = EMAIL;
    fixture = createGmailWebFixture({ email: EMAIL, identity: () => ({ email: shown }) });
    const w = writer();
    const ref = await w.createDraft(fields('Identity'));
    const writes = fixture.writes().length;
    const drafts = fixture.drafts().length;
    shown = 'someone-else@gmail.com';
    // The same writer after the page loads the other identity, and fresh writers.
    await page.reload();
    const code = async (run: Promise<unknown>) => ((await run.catch((e: unknown) => e)) as { code?: string }).code;
    expect(await code(w.updateDraft(ref.draftId, fields('Identity 2')))).toBe('reconnect-needed');
    expect(await code(writer().createDraft(fields('Other')))).toBe('reconnect-needed');
    expect(await code(writer().replyDraft('18c0000000000002', fields('Re: Quarterly report')))).toBe(
      'reconnect-needed',
    );
    expect(await code(writer().deleteDraft(ref.draftId))).toBe('reconnect-needed');
    expect(await code(writer().sendDraft(ref.draftId))).toBe('reconnect-needed');
    expect(fixture.writes()).toHaveLength(writes);
    expect(fixture.drafts()).toHaveLength(drafts);
    expect(fixture.sendCalls()).toBe(0);
  });
});

// The compose form makes several saves and reads for 1 write: each test runs longer than the default.
describe('Gmail browser writer: reply card and new message read-back (task 5.3)', { timeout: 30_000 }, () => {
  it('reads To, Cc and Bcc back from a reply card in the thread and stops on an extra Bcc', async () => {
    const w = writer();
    const reply = await w.replyDraft('18c0000000000002', fields('Re: Quarterly report', { bcc: ['dee@example.org'] }));
    fixture.setComposeExtraRecipient('eve@example.net', 'bcc');
    const fresh = writer();
    const error = await fresh.sendDraft(reply.draftId).catch((e: unknown) => e);
    expect((error as GmailWriteNotStartedError).code).toBe('browser-extra-recipient');
    expect(await page.locator('[role="region"][aria-label="Reply"] input[name="draft"]').count()).toBe(1);
    expect(fixture.sendCalls()).toBe(0);
    fixture.setComposeExtraRecipient(null);
    const sent = await writer().sendDraft(reply.draftId);
    expect(fixture.message(sent.messageId)?.threadId).toBe('18c0000000000002');
    expect(fixture.sendCalls()).toBe(1);
  });

  it('reads Bcc back from a new message and sends it when all 3 fields match', async () => {
    const w = writer();
    const ref = await w.createDraft(fields('With Bcc', { bcc: ['dee@example.org'] }));
    fixture.setComposeExtraRecipient('eve@example.net', 'cc');
    expect(
      (
        (await writer()
          .sendDraft(ref.draftId)
          .catch((e: unknown) => e)) as GmailWriteNotStartedError
      ).code,
    ).toBe('browser-extra-recipient');
    fixture.setComposeExtraRecipient(null);
    await writer().sendDraft(ref.draftId);
    expect(fixture.sendCalls()).toBe(1);
  });
});
