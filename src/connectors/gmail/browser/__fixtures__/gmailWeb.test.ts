/**
 * The controls of the fixture Gmail web app that the Gmail Electron specs use (add-browser-session-sources task 17.1):
 * changes made outside Brief, the label-change ledger, and the mailbox kept across an app restart.
 */
import { describe, expect, it } from 'vitest';
import type { FixtureReply } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import {
  addedGmailMessage,
  createGmailWebFixture,
  FIXTURE_PDF_BYTES,
  isGmailReadCall,
  type GmailWebFixture,
} from './gmailWeb';

const EMAIL = 'fixture-user@gmail.com';
const FRIDAY = '18c0000000000001';

const call = async (
  fixture: GmailWebFixture,
  method: string,
  path: string,
  o: { body?: string; xsrf?: string } = {},
): Promise<FixtureReply> =>
  (await fixture.route({
    provider: 'google',
    app: 'mail',
    method,
    path,
    headers: { host: 'mail.google.localhost', ...(o.xsrf ? { 'x-framework-xsrf-token': o.xsrf } : {}) },
    body: o.body ?? '',
  } as Parameters<GmailWebFixture['route']>[0]))!;

/** The page's own session header, as the app page holds it. */
async function xsrfOf(fixture: GmailWebFixture): Promise<string> {
  const page = await call(fixture, 'GET', '/mail/u/0/');
  return /const XSRF = "([^"]+)"/.exec(String(page.body))![1]!;
}

describe('fixture Gmail controls (task 17.1)', () => {
  it('records each label change, also an ignored one, and changes labels from outside Brief', async () => {
    const fixture = createGmailWebFixture({ email: EMAIL });
    const xsrf = await xsrfOf(fixture);
    const modify = (add: string[], remove: string[]) =>
      call(fixture, 'POST', '/sync/u/0/i/s', {
        xsrf,
        body: JSON.stringify({ action: 'labels.modify', messageId: FRIDAY, add, remove }),
      });
    await modify(['STARRED'], []);
    fixture.ignoreNextLabelChange();
    await modify([], ['STARRED']);
    expect(fixture.labelChanges()).toEqual([`+STARRED ${FRIDAY}`, `-STARRED ${FRIDAY}`]);
    expect(fixture.labels(FRIDAY)).toEqual(['INBOX', 'UNREAD', 'STARRED']);
    // A change outside Brief is no write of Brief's.
    expect(fixture.changeLabels(FRIDAY, [], ['STARRED'])).toBe(true);
    expect(fixture.labels(FRIDAY)).toEqual(['INBOX', 'UNREAD']);
    expect(fixture.changeLabels('18cfffffffffffff', ['STARRED'], [])).toBe(false);
    expect(fixture.labelChanges()).toHaveLength(2);
  });

  it('adds a message with an HTML part and a file, and keeps the plain form without them', () => {
    const now = Date.UTC(2026, 11, 7, 12);
    const designed = addedGmailMessage(
      EMAIL,
      {
        id: '18c00000000000d1',
        subject: 'Statement',
        html: '<h1>Your statement is now online.</h1>',
        snippet: 'Your statement',
        files: [{ filename: 'report.pdf', type: 'application/pdf', base64: FIXTURE_PDF_BYTES.toString('base64') }],
        labelIds: ['INBOX', 'UNREAD'],
        minutesAgo: 5,
      },
      now,
    );
    expect(designed).toMatchObject({
      id: '18c00000000000d1',
      threadId: '18c00000000000d1',
      labelIds: ['INBOX', 'UNREAD'],
      internalDate: now - 5 * 60_000,
      snippet: 'Your statement',
    });
    expect(designed.files).toEqual([{ filename: 'report.pdf', type: 'application/pdf', bytes: FIXTURE_PDF_BYTES }]);
    expect(designed.raw).toContain('Content-Type: text/html');
    expect(designed.raw).not.toContain('Content-Type: text/plain');
    expect(designed.raw).toContain('Content-Disposition: attachment; filename="report.pdf"');
    expect(designed.raw).toContain(Buffer.from('<h1>Your statement is now online.</h1>').toString('base64'));

    const plain = addedGmailMessage(EMAIL, { id: '18c00000000000d2', subject: 'Hello' }, now);
    expect(plain).toMatchObject({ threadId: '18c00000000000d2', labelIds: ['INBOX'], snippet: 'Hello' });
    expect(plain.files).toBeUndefined();
    expect(plain.raw).toContain('From: Dee Work <dee@example.com>');
    expect(plain.raw).toContain(`To: ${EMAIL}`);
    expect(plain.raw).toContain('Content-Type: text/plain');
    expect(plain.raw).not.toContain('multipart/mixed');
  });

  it('drops a hidden message from the mailbox and from its snapshot, so a spec can start from its own mail', () => {
    const fixture = createGmailWebFixture({ email: EMAIL });
    const before = fixture.snapshot().messages.map((m) => m.id);
    expect(before).toContain(FRIDAY);
    fixture.hide(FRIDAY, 'all');
    expect(fixture.message(FRIDAY)).toBeUndefined();
    expect(fixture.snapshot().messages.map((m) => m.id)).toEqual(before.filter((id) => id !== FRIDAY));
    const kept = createGmailWebFixture({ email: EMAIL, state: fixture.snapshot() });
    expect(kept.message(FRIDAY)).toBeUndefined();
  });

  it('tells the reads that a slowed mailbox delays from the app page and the writes', () => {
    expect(isGmailReadCall('POST', '/sync/u/0/i/bv')).toBe(true);
    expect(isGmailReadCall('POST', '/sync/u/1/i/fd')).toBe(true);
    expect(isGmailReadCall('GET', '/mail/u/0/?ui=2&ik=k&view=att&th=18c0000000000001&attid=0')).toBe(true);
    expect(isGmailReadCall('GET', '/mail/u/0/')).toBe(false);
    expect(isGmailReadCall('POST', '/sync/u/0/i/s')).toBe(false);
    expect(isGmailReadCall('GET', '/')).toBe(false);
  });

  it('adds, revises and removes a draft from outside Brief', () => {
    const fixture = createGmailWebFixture({ email: EMAIL });
    const added = fixture.addDraft({
      draftSync: 'msg-a:r900001',
      threadSync: 'thread-a:r900002',
      messageId: '18d00000000f0001',
      to: ['dana@example.com'],
      subject: 'Offsite plan',
      text: 'Day 1',
      html: '<table><tr><td>Day 1</td></tr></table>',
    });
    expect(added.draftId).toBe('r900001_ar900002');
    expect(fixture.message('18d00000000f0001')?.labelIds).toEqual(['DRAFT']);

    expect(fixture.reviseDraft(added.draftId, { text: 'Edited in Gmail.' })).toBe(true);
    const [revised] = fixture.drafts();
    expect(revised).toMatchObject({ draftId: added.draftId, text: 'Edited in Gmail.', html: added.html });
    expect(revised!.messageId).not.toBe(added.messageId);
    expect(fixture.message(added.messageId)).toBeUndefined();
    expect(fixture.message(revised!.messageId)?.labelIds).toEqual(['DRAFT']);

    expect(fixture.removeDraft(added.draftId)).toBe(true);
    expect(fixture.drafts()).toEqual([]);
    expect(fixture.message(revised!.messageId)).toBeUndefined();
    expect(fixture.removeDraft(added.draftId)).toBe(false);
    expect(fixture.reviseDraft(added.draftId, { text: 'x' })).toBe(false);
  });

  it('holds the Sent message of a held send until it is released, and sends nothing for a lost send', async () => {
    const fixture = createGmailWebFixture({ email: EMAIL });
    const xsrf = await xsrfOf(fixture);
    const draft = (n: number) =>
      fixture.addDraft({
        draftSync: `msg-a:r90000${n}`,
        threadSync: `thread-a:r90010${n}`,
        messageId: `18d00000000f000${n}`,
        to: ['dana@example.com'],
        subject: `Draft ${n}`,
        text: 'Body',
        html: '<p>Body</p>',
      });
    const send = (draftSync: string) =>
      call(fixture, 'POST', '/sync/u/0/i/s', { xsrf, body: JSON.stringify({ action: 'draft.send', draftSync }) });
    const sentBefore = fixture.sent().length;

    fixture.setSendOutcome('lost');
    expect((await send(draft(1).draftSync)).status ?? 200).toBe(200);
    expect(fixture.drafts().map((d) => d.subject)).toEqual(['Draft 1']);
    expect(fixture.sent()).toHaveLength(sentBefore);

    fixture.setSendOutcome('held');
    expect((await send(draft(2).draftSync)).status ?? 200).toBe(200);
    expect(fixture.drafts().map((d) => d.subject)).toEqual(['Draft 1']);
    expect(fixture.sent()).toHaveLength(sentBefore);
    expect(fixture.sendCalls()).toBe(2);
    expect(fixture.releaseHeldSends()).toBe(1);
    expect(fixture.sent()).toHaveLength(sentBefore + 1);
    expect(fixture.releaseHeldSends()).toBe(0);
  });

  it('gives 1 message the faults of the resilience suite, and heals it (make-source-imports-resilient 4.1)', async () => {
    const fixture = createGmailWebFixture({ email: EMAIL });
    const xsrf = await xsrfOf(fixture);
    const raw = (id: string) =>
      call(fixture, 'GET', `/mail/u/0/?ui=2&ik=${fixture.ik}&view=att&th=${id}&attid=0&disp=comp&safe=1&zw`);
    /** The list page `page` of 1 thread for each page, in the real app's array form. */
    const list = async (page: number): Promise<unknown> => {
      const request: unknown[] = Array.from({ length: 16 }, () => null);
      Object.assign(request, { 1: 1, 3: '-in:spam -in:trash', 9: page });
      const reply = await call(fixture, 'POST', '/sync/u/0/i/bv', { xsrf, body: JSON.stringify([request]) });
      return JSON.parse(String(reply.body)) as unknown;
    };
    /** The receive time of each message entry of a list answer. */
    const times = (answer: unknown): unknown[] =>
      (((answer as unknown[])[2] ?? []) as unknown[][]).flatMap((entry) =>
        ((entry[0] as unknown[])[4] as unknown[][]).map((m) => m[6]),
      );

    fixture.setMessageFault(FRIDAY, 'html');
    expect(await raw(FRIDAY)).toMatchObject({ type: expect.stringMatching(/^text\/html/) });
    fixture.setMessageFault(FRIDAY, 'server-error');
    expect((await raw(FRIDAY)).status).toBe(503);
    fixture.setMessageFault(FRIDAY, 'not-a-message');
    expect(await raw(FRIDAY)).toMatchObject({ type: 'message/rfc822', body: 'not a message' });
    // Another message answers as usual.
    expect((await raw('18c0000000000002')).type).toBe('message/rfc822');

    fixture.setMessageFault(FRIDAY, 'list-entry');
    expect(times(await list(0))).toEqual(['changed']);
    expect(times(await list(1))).toEqual([expect.any(Number), expect.any(Number)]);

    // The heal switch: the message answers as usual again.
    fixture.setMessageFault(FRIDAY, null);
    expect(times(await list(0))).toEqual([expect.any(Number)]);
    expect(await raw(FRIDAY)).toMatchObject({ type: 'message/rfc822', body: fixture.message(FRIDAY)!.raw });

    // A list of another form from page 1 on: page 0 still answers as usual.
    fixture.setMalformed('list', { fromPage: 1 });
    expect(times(await list(0))).toEqual([expect.any(Number)]);
    expect(await list(1)).toEqual([0, null, 'changed']);
    fixture.setMalformed('list');
    expect(await list(0)).toEqual([0, null, 'changed']);
  });

  it('keeps its messages, drafts, ids and counters through a snapshot', async () => {
    const first = createGmailWebFixture({ email: EMAIL });
    const xsrf = await xsrfOf(first);
    await call(first, 'POST', '/sync/u/0/i/s', {
      xsrf,
      body: JSON.stringify({ action: 'labels.modify', messageId: FRIDAY, add: ['STARRED'], remove: [] }),
    });
    first.addDraft({
      draftSync: 'msg-a:r900001',
      threadSync: 'thread-a:r900002',
      messageId: '18d00000000f0001',
      to: ['dana@example.com'],
      subject: 'Offsite plan',
      text: 'Day 1',
      html: '<p>Day 1</p>',
    });
    first.reviseDraft('r900001_ar900002', { text: 'Day 2' });
    // Through JSON, as the spec's file keeps it.
    const state = JSON.parse(JSON.stringify(first.snapshot())) as ReturnType<GmailWebFixture['snapshot']>;
    const second = createGmailWebFixture({ email: EMAIL, state });
    expect(second.labels(FRIDAY)).toContain('STARRED');
    expect(second.drafts()).toEqual(first.drafts());
    expect(second.labelChanges()).toEqual([`+STARRED ${FRIDAY}`]);
    expect(second.writes()).toEqual(['labels.modify']);
    expect(second.stateChanges()).toBe(1);
    expect(Buffer.from(second.message('18c0000000000002')!.files![0]!.bytes)).toEqual(FIXTURE_PDF_BYTES);
    // The next id goes on from the kept one: no id of the kept mailbox comes again.
    second.reviseDraft('r900001_ar900002', { text: 'Day 3' });
    expect(second.drafts()[0]!.messageId).not.toBe(first.drafts()[0]!.messageId);
    expect(second.message(first.drafts()[0]!.messageId)).toBeUndefined();
  });
});
