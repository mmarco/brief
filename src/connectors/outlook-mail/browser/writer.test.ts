import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import { OutlookCreatedDraftError, OutlookWriteNotStartedError, type OutlookDraftFields } from '../types';
import { createOutlookBrowserClient } from './client';
import {
  assertOutlookWriteCall,
  createOutlookBrowserWriter,
  isOutlookWriteCall,
  OUTLOOK_WRITE_ACTIONS,
} from './writer';
import { createOwaWebFixture, OWA_FIXTURE_PDF, type OwaWebFixture } from './__fixtures__/owaWeb';

const EMAIL = 'fixture-user@outlook.com';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: OwaWebFixture;
let signedIn: Array<{ email: string }>;
let page: Page;
let files: string;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-outlook-writer-'));
  files = mkdtempSync(join(tmpdir(), 'brief-outlook-writer-files-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
  rmSync(files, { recursive: true, force: true });
});

beforeEach(async () => {
  signedIn = [{ email: EMAIL }];
  fixture = createOwaWebFixture({ accounts: () => signedIn });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

function writer(o: { confirmTimeoutMs?: number; state?: BrowserAccountState } = {}) {
  return createOutlookBrowserWriter(page, {
    origins: server.origins('microsoft'),
    clock: systemClock,
    confirmTimeoutMs: o.confirmTimeoutMs ?? 5_000,
    account: EMAIL,
    sessionState: () => o.state ?? 'connected',
  });
}

const fields = (to: string[], subject = 'Plan'): OutlookDraftFields => ({
  to,
  cc: [],
  bcc: [],
  subject,
  html: `<p>${subject}</p>`,
});

describe('Outlook browser writer: drafts, send and the forward file (D6, D15)', () => {
  it('saves a new draft and confirms it from Drafts', async () => {
    const w = writer();
    const saved = await w.create(fields(['ana@example.com']), null);
    expect(saved).toMatchObject({ isDraft: true, parentFolderId: 'fx-p-drafts', subject: 'Plan' });
    expect(fixture.message(EMAIL, saved.id)?.toRecipients).toEqual([{ emailAddress: { address: 'ana@example.com' } }]);
    const updated = await w.update(saved.id, fields(['ana@example.com', 'ben@example.com'], 'Plan 2'));
    expect(updated.subject).toBe('Plan 2');
    expect(fixture.writes(EMAIL).map((x) => x.split(' ')[0])).toEqual(['CreateItem', 'UpdateItem']);
  });

  it('adds and removes a file and confirms each from the draft', async () => {
    const w = writer();
    const saved = await w.create(fields(['ana@example.com']), null);
    const path = join(files, 'notes.txt');
    writeFileSync(path, 'notes');
    await w.addFile(saved.id, {
      id: 'f1',
      path,
      name: 'notes.txt',
      mimeType: 'text/plain',
      size: 5,
      sha256: createHash('sha256').update('notes').digest('hex'),
    } as never);
    const attached = await w.attachments(saved.id);
    expect(attached.map((a) => [a.name, a.size])).toEqual([['notes.txt', 37]]);
    await w.removeAttachment(saved.id, attached[0]!.id);
    expect(await w.attachments(saved.id)).toEqual([]);
  });

  it('discards a draft into Deleted Items and confirms that Drafts no longer holds it', async () => {
    const w = writer();
    const saved = await w.create(fields(['ana@example.com']), null);
    await w.discard(saved.id);
    expect(await w.message(saved.id)).toBeNull();
    expect(fixture.message(EMAIL, `${saved.id}-deleted`)?.parentFolderId).toBe('fx-p-deleteditems');
  });

  it('sends once and confirms the send from Sent Items', async () => {
    const w = writer();
    const saved = await w.create(fields(['ana@example.com']), null);
    const result = await w.send(saved.id, { to: ['ana@example.com'], cc: [], bcc: [] });
    expect(result).toEqual({ sentMessageId: `${saved.id}-sent` });
    expect(fixture.sendCalls(EMAIL)).toBe(1);
    expect(fixture.sent(EMAIL).map((m) => m.parentFolderId)).toEqual(['fx-p-sentitems']);
    expect(fixture.writes(EMAIL).at(-1)).toBe(`UpdateItem ${saved.id} SendAndSaveCopy`);
  });

  it('stops before dispatch if the final draft no longer matches the staged content', async () => {
    const w = writer();
    const saved = await w.create(fields(['ana@example.com']), null);
    const pending = w.send(saved.id, {
      to: ['ana@example.com'],
      cc: [],
      bcc: [],
      stillMatchesDraft: () => false,
    });
    await expect(pending).rejects.toMatchObject({ code: 'outlook-mail-conflict' });
    expect(fixture.sendCalls(EMAIL)).toBe(0);
  });

  it('a read-back mismatch or an extra recipient is not sent, with 0 dispatches', async () => {
    const w = writer();
    const saved = await w.create(fields(['ana@example.com']), null);
    await expect(w.send(saved.id, { to: ['ana@example.com', 'ben@example.com'], cc: [], bcc: [] })).rejects.toEqual(
      new OutlookWriteNotStartedError('browser-recipient-mismatch'),
    );
    await expect(w.send(saved.id, { to: [], cc: [], bcc: [] })).rejects.toEqual(
      new OutlookWriteNotStartedError('browser-extra-recipient'),
    );
    expect(fixture.sendCalls(EMAIL)).toBe(0);
  });

  it('a send while the account needs sign-in dispatches nothing', async () => {
    const saved = await writer().create(fields(['ana@example.com']), null);
    await expect(
      writer({ state: 'sign-in-needed' }).send(saved.id, { to: ['ana@example.com'], cc: [], bcc: [] }),
    ).rejects.toEqual(new OutlookWriteNotStartedError('reconnect-needed'));
    expect(fixture.sendCalls(EMAIL)).toBe(0);
  });

  it('a send that Sent Items never shows is unknown, and nothing is sent again', async () => {
    const w = writer({ confirmTimeoutMs: 1_500 });
    const saved = await w.create(fields(['ana@example.com']), null);
    fixture.setSentVisible(false);
    await expect(w.send(saved.id, { to: ['ana@example.com'], cc: [], bcc: [] })).rejects.toMatchObject({
      code: 'outlook-mail-send-unconfirmed',
    });
    expect(fixture.sendCalls(EMAIL)).toBe(1);
  });

  it('opens the plain app page, and the login_hint page only when the plain page shows another account', async () => {
    await writer().create(fields(['ana@example.com']), null);
    // On the real app each login_hint load starts a silent authorize (2026-12-06).
    expect(fixture.hintedLoads()).toBe(0);
    signedIn = [{ email: EMAIL }, { email: 'other@outlook.com' }];
    const saved = await writer().create(fields(['ana@example.com']), null);
    expect(fixture.message(EMAIL, saved.id)?.isDraft).toBe(true);
    expect(fixture.hintedLoads()).toBe(1);
  });

  it('creates a native reply in the thread and gives it exactly the chosen fields', async () => {
    const w = writer();
    // The real app refuses a reply without the original's change key (2026-12-06); the fixture does too.
    const reply = await w.create(fields(['ana@example.com'], 'RE: Launch plan'), { id: 'fx-p-in-1', kind: 'reply' });
    expect(reply).toMatchObject({ conversationId: 'conv-plan', subject: 'RE: Launch plan', isDraft: true });
    expect(reply.toRecipients).toEqual([{ emailAddress: { address: 'ana@example.com' } }]);
    expect(fixture.writes(EMAIL)[0]).toBe(`CreateItem ${reply.id}`);
    // Compose proves a reply's thread from these headers of the read-back draft (proveProviderThread).
    expect((await w.message(reply.id))?.internetMessageHeaders).toEqual(
      expect.arrayContaining([
        { name: 'In-Reply-To', value: '<fx-p-in-1@fixture.example>' },
        { name: 'References', value: '<fx-p-in-1@fixture.example>' },
      ]),
    );
    const forward = await w.create(fields(['ben@example.com'], 'FW: Launch plan'), {
      id: 'fx-p-in-1',
      kind: 'forward',
    });
    expect((await w.attachments(forward.id)).map((a) => a.name)).toContain('deck.pdf');
  });

  it('downloads the original bytes of a forward through the page', async () => {
    const client = createOutlookBrowserClient(page, {
      origins: server.origins('microsoft'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: EMAIL,
    });
    const path = join(files, 'deck.pdf');
    rmSync(path, { force: true });
    await client.downloadAttachment('fx-p-in-1', 'fx-att-deck', 'file', path, new AbortController().signal);
    expect(readFileSync(path).equals(OWA_FIXTURE_PDF)).toBe(true);
  });

  it('refuses to change a message that is not a draft, before it acts in the page', async () => {
    const w = writer();
    await expect(w.discard('fx-p-in-1')).rejects.toMatchObject({ code: 'outlook-mail-not-draft' });
    await expect(w.update('fx-p-in-1', fields(['x@example.com']))).rejects.toMatchObject({
      code: 'outlook-mail-not-draft',
    });
    await expect(w.send('fx-p-in-1', { to: ['ana@example.com'], cc: [], bcc: [] })).rejects.toMatchObject({
      code: 'outlook-mail-not-draft',
    });
    expect(fixture.writes(EMAIL)).toEqual([]);
    expect(fixture.sendCalls(EMAIL)).toBe(0);
    for (const action of ['MoveItem', 'MarkAllItemsAsRead', 'EmptyFolder', 'UpdateFolder'])
      expect(isOutlookWriteCall('POST', `/owa/service.svc?action=${action}&app=Mail`)).toBe(false);
    // The real app refuses `SendItem` (2026-12-06): the send is an `UpdateItem` with `SendAndSaveCopy`.
    expect(() => assertOutlookWriteCall('POST', '/owa/service.svc?action=SendItem&app=Mail')).toThrow();
    expect(() => assertOutlookWriteCall('POST', '/owa/service.svc?action=UpdateItem&app=Mail')).not.toThrow();
    expect(OUTLOOK_WRITE_ACTIONS).not.toContain('MoveItem');
  });

  it('a lost session before a change is not started', async () => {
    signedIn = [];
    await expect(writer().create(fields(['ana@example.com']), null)).rejects.toEqual(
      new OutlookWriteNotStartedError('reconnect-needed'),
    );
    expect(fixture.writes(EMAIL)).toEqual([]);
  });

  it('a created draft whose read-back fails names the new draft', async () => {
    const w = writer();
    await w.verifyAccount();
    fixture.setMalformed('item');
    const error = await w.create(fields(['ana@example.com']), null).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OutlookCreatedDraftError);
    expect((error as OutlookCreatedDraftError).messageId).toMatch(/^fx-draft-/);
  });
});
