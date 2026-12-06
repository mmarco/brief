/**
 * The one Outlook dev-fixture corpus (D139), exercised through the real Graph client and the real connector: the
 * same objects the dev fixture and e2e use.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { outlookMailRepository } from '../../db/outlook-mail/outlookMail';
import { applyOutlookFolderTree, saveOutlookDeltaLink } from '../../db/outlook-mail/outlookMailFolders';
import { runSourceStream } from '../../index/sourceStream';
import { microsoftAccountKey } from '../../source/accountKeys';
import { createOutlookGraph, isAllowedGraphUrl } from './graph-client';
import { createOutlookGraphWriter } from './graph-writer';
import { OUTLOOK_MAIL_STREAM, OutlookMailSourceConnector, type OutlookMailCheckpoint } from './source-connector';
import { createOutlookFixture, FIXTURE_PERSONAL, FIXTURE_WORK, type OutlookFixture } from './test-fixtures';

const NOW = Date.UTC(2026, 9, 13);
const graphFor = (address: string, f = createOutlookFixture({ now: () => NOW })) => ({
  f,
  g: createOutlookGraph({
    accessToken: `fixture-at:${address}`,
    expiresAtMs: NOW + 3_600_000,
    fetchImpl: f.fetchImpl,
    now: () => NOW,
    sleep: async () => {},
  }),
});

describe('Outlook fixture corpus', () => {
  it('native reply fixtures retain the parent RFC headers and conversation', async () => {
    const { f, g } = graphFor(FIXTURE_PERSONAL.address);
    const writer = createOutlookGraphWriter({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: NOW + 3_600_000,
      now: () => NOW,
      accountAddress: FIXTURE_PERSONAL.address,
      fetchImpl: f.fetchImpl,
    });
    const parent = await g.message('fx-p-in-1');
    for (const kind of ['reply', 'reply-all'] as const) {
      const reply = await writer.create(
        { to: ['ana@example.com'], cc: [], bcc: [], subject: 'Re: Launch plan', html: '<p>Reply</p>' },
        { id: 'fx-p-in-1', kind },
      );
      const observed = await writer.message(reply.id);
      expect(observed?.conversationId).toBe(parent?.conversationId);
      expect(observed?.internetMessageHeaders).toEqual(
        expect.arrayContaining([
          { name: 'In-Reply-To', value: parent!.internetMessageId! },
          { name: 'References', value: parent!.internetMessageId! },
        ]),
      );
    }
  });
  it('answers /me per token and refuses an unknown token', async () => {
    expect((await graphFor(FIXTURE_PERSONAL.address).g.me()).mail).toBe(FIXTURE_PERSONAL.address);
    expect((await graphFor(FIXTURE_WORK.address).g.me()).userPrincipalName).toBe(FIXTURE_WORK.address);
    // A 401 on a token with an hour left is Microsoft rejecting it, not expiry (R1-I1).
    await expect(graphFor('nobody@example.com').g.me()).rejects.toMatchObject({ code: 'outlook-mail-token-rejected' });
  });
  it('has the folders, roles and messages design D139 lists', async () => {
    const { g } = graphFor(FIXTURE_PERSONAL.address);
    const known = await g.wellKnownFolderIds();
    expect(Object.keys(known).sort()).toEqual(['archive', 'deleteditems', 'drafts', 'inbox', 'junkemail', 'sentitems']);
    const names = (await g.folders()).map((f) => f.displayName).sort();
    expect(names).toEqual(['Archive', 'Clients', 'Deleted Items', 'Drafts', 'Inbox', 'Junk Email', 'Sent Items']);
    const inbox = await g.messageDelta(known.inbox!, null, NOW - 365 * 86_400_000);
    expect(inbox.items.map((i) => i.id).sort()).toEqual(['fx-p-in-1', 'fx-p-in-2']);
    // Microsoft's documented form, which the guard must accept on the next check.
    expect(inbox.deltaLink).toMatch(
      /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/mailfolders\('.+'\)\/messages\/delta\?\$deltatoken=/,
    );
    expect(isAllowedGraphUrl(inbox.deltaLink!)).toBe(true);
    const one = await g.message('fx-p-in-1');
    expect(one).toMatchObject({
      isRead: false,
      flag: { flagStatus: 'flagged' },
      conversationId: 'conv-plan',
      hasAttachments: true,
    });
    expect((await g.attachments('fx-p-in-1')).map((a) => a['@odata.type'])).toEqual([
      '#microsoft.graph.fileAttachment',
      '#microsoft.graph.itemAttachment',
      '#microsoft.graph.referenceAttachment',
    ]);
  });
  it('serves one 429 on the first Inbox delta, then the page', async () => {
    const { f, g } = graphFor(FIXTURE_PERSONAL.address);
    const known = await g.wellKnownFolderIds();
    await g.messageDelta(known.inbox!, null, 0);
    expect(f.calls.filter((c) => c.includes('/messages/delta')).length).toBe(2);
  });
  it('refuses writes outside the closed draft route set', async () => {
    const { f } = graphFor(FIXTURE_PERSONAL.address);
    const res = await f.fetchImpl('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: { authorization: `Bearer fixture-at:${FIXTURE_PERSONAL.address}` },
    });
    expect(res.status).toBe(400);
  });
  it('keeps draft writes in the selected in-memory mailbox with immutable IDs', async () => {
    const fixture = createOutlookFixture({ now: () => NOW });
    const writer = createOutlookGraphWriter({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: NOW + 3_600_000,
      now: () => NOW,
      accountAddress: FIXTURE_PERSONAL.address,
      fetchImpl: fixture.fetchImpl,
      uploadFetchImpl: fixture.fetchImpl,
    });
    const fields = {
      to: ['friend@example.test'],
      cc: [],
      bcc: [],
      subject: 'Formatted draft',
      html: '<p><strong>Hello</strong></p>',
    };
    const created = await writer.create(fields, null);
    expect(created.id).toMatch(/^AAMk-fixture-compose-/);
    expect(created.body.content).toBe(fields.html);
    expect(created.isDraft).toBe(true);
    const changed = await writer.update(created.id, { ...fields, subject: 'Revised draft' });
    expect(changed.subject).toBe('Revised draft');
    expect(changed.changeKey).not.toBe(created.changeKey);
    fixture.corpus.editDraft(FIXTURE_PERSONAL.address, created.id, 'Native edit');
    expect((await writer.message(created.id))?.subject).toBe('Native edit');
    expect(await writer.send(created.id)).toBe('accepted');
    expect((await writer.message(created.id))?.isDraft).toBe(false);
    expect(fixture.calls.filter((call) => call.includes('/send'))).toHaveLength(1);
    const other = createOutlookGraphWriter({
      accessToken: `fixture-at:${FIXTURE_WORK.address}`,
      expiresAtMs: NOW + 3_600_000,
      now: () => NOW,
      accountAddress: FIXTURE_WORK.address,
      fetchImpl: fixture.fetchImpl,
    });
    expect(await other.message(created.id)).toBeNull();
  });
  it('creates native reply, reply-all and forward drafts then replaces each whole HTML body', async () => {
    const fixture = createOutlookFixture({ now: () => NOW });
    const writer = createOutlookGraphWriter({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: NOW + 3_600_000,
      now: () => NOW,
      accountAddress: FIXTURE_PERSONAL.address,
      fetchImpl: fixture.fetchImpl,
    });
    for (const kind of ['reply', 'reply-all', 'forward'] as const) {
      const html = `<p>New ${kind}</p><blockquote>Original once</blockquote>`;
      const created = await writer.create(
        { to: [], cc: [], bcc: [], subject: 'Response', html },
        { id: 'fx-p-in-1', kind },
      );
      expect(created.body.content).toBe(html);
      expect(created.body.content.match(/Original once/g)).toHaveLength(1);
      expect(created.isDraft).toBe(true);
    }
    expect(fixture.calls.filter((call) => /createReply|createForward/.test(call))).toHaveLength(3);
  });
  it('answers a missing message with ErrorItemNotFound, and keeps the accounts apart', async () => {
    expect(await graphFor(FIXTURE_PERSONAL.address).g.message('fx-nope')).toBeNull();
    expect(await graphFor(FIXTURE_WORK.address).g.message('fx-p-in-1')).toBeNull();
    expect(await graphFor(FIXTURE_WORK.address).g.message('fx-w-in-1')).toMatchObject({ isRead: false });
  });
  it('gives the cloud link its address and a download its declared size', async () => {
    const { g } = graphFor(FIXTURE_PERSONAL.address);
    const [pdf, , link] = await g.attachments('fx-p-in-1');
    expect(pdf).toMatchObject({ name: 'deck.pdf', contentType: 'application/pdf', size: 1234 });
    expect(link!.sourceUrl).toMatch(/^https:\/\//);
    const { f } = graphFor(FIXTURE_PERSONAL.address);
    const res = await f.fetchImpl(
      `https://graph.microsoft.com/v1.0/me/messages/fx-p-in-1/attachments/${pdf!.id}/$value`,
      { headers: { authorization: `Bearer fixture-at:${FIXTURE_PERSONAL.address}` } },
    );
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(1234);
    const again = await f.fetchImpl(
      `https://graph.microsoft.com/v1.0/me/messages/fx-p-in-1/attachments/${pdf!.id}/$value`,
      { headers: { authorization: `Bearer fixture-at:${FIXTURE_PERSONAL.address}` } },
    );
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(bytes);
  });
});

describe('the corpus through the connector', () => {
  const setup = () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(
      db,
      'outlook-mail',
      microsoftAccountKey(FIXTURE_PERSONAL.tenantId, FIXTURE_PERSONAL.address),
    );
    const account = { id: a.id, generation: setSourceEnabled(db, a.id, true).generation };
    const fixture = createOutlookFixture({ now: () => NOW });
    const run = () =>
      runSourceStream({
        db,
        account,
        stream: OUTLOOK_MAIL_STREAM,
        repositories: { 'outlook-mail': outlookMailRepository },
        limits: { records: 2000, bytes: 32 * 1024 * 1024 },
        staleCode: 'stale-outlook-mail-request',
        signal: new AbortController().signal,
        consumesBudget: (_e, i) => i > 1,
        afterAccept: async (e) => {
          const cp = e.checkpoint as unknown as OutlookMailCheckpoint;
          if (cp?.saved) saveOutlookDeltaLink(db, account.id, cp.saved.folderId, cp.saved.deltaLink);
        },
        connector: (operationId) =>
          new OutlookMailSourceConnector({
            graph: graphFor(FIXTURE_PERSONAL.address, fixture).g,
            accountId: account.id,
            accountKey: 'k',
            address: FIXTURE_PERSONAL.address,
            generation: account.generation,
            operationId,
            days: 365,
            workDomains: [],
            now: () => NOW,
            ports: {
              progress: () => ({
                checkpoint: sourceCheckpoint(db, account.id, OUTLOOK_MAIL_STREAM),
                sequence: getSourceConnection(db, account.id).last_sequence,
              }),
              retained: (ids) =>
                new Set(
                  [...readSourceRecords(db, account.id, ids).values()]
                    .filter((r) => r.state === 'live')
                    .map((r) => r.native_key),
                ),
              retainedPage: (after, limit) =>
                outlookMailRepository
                  .enumerateScope(db, account.id, { kind: 'account' }, after, limit)
                  .map((r) => ({ id: r.id, nativeKey: r.native_key })),
              applyTree: (folders) => applyOutlookFolderTree(db, account.id, folders),
            },
          }),
      });
    const live = (): string[] =>
      (
        db.prepare("SELECT native_key FROM source_records WHERE state='live' ORDER BY native_key").all() as Array<{
          native_key: string;
        }>
      ).map((r) => r.native_key);
    const held = (id: string): number | undefined =>
      (
        db
          .prepare(
            'SELECT m.held FROM outlook_mail_messages m JOIN source_records r ON r.id=m.record_id WHERE r.native_key=?',
          )
          .get(id) as { held: number } | undefined
      )?.held;
    return { fixture, run, live, held };
  };
  const fetched = (f: OutlookFixture, id: string): boolean =>
    f.calls.some((c) => c === `GET /v1.0/me/messages/${id}` || c.startsWith(`GET /v1.0/me/messages/${id}/`));

  it('a first walk holds every held folder in the window and never reads Junk, Deleted Items or older mail', async () => {
    const { fixture, run, live } = setup();
    await run();
    expect(live()).toEqual(['fx-p-arch-1', 'fx-p-cl-1', 'fx-p-draft-1', 'fx-p-in-1', 'fx-p-in-2', 'fx-p-sent-1']);
    expect(fetched(fixture, 'fx-p-in-1')).toBe(true);
    for (const id of ['fx-p-junk-1', 'fx-p-del-1', 'fx-p-old-1']) expect(fetched(fixture, id), id).toBe(false);
  });
  it('a move and a deletion queued on the corpus are seen by the next check', async () => {
    const { fixture, run, live, held } = setup();
    await run();
    fixture.corpus.move(FIXTURE_PERSONAL.address, 'fx-p-in-2', 'deleteditems');
    fixture.corpus.destroy(FIXTURE_PERSONAL.address, 'fx-p-arch-1');
    await run();
    expect(held('fx-p-in-2')).toBe(0);
    expect(live()).toEqual(['fx-p-cl-1', 'fx-p-draft-1', 'fx-p-in-1', 'fx-p-in-2', 'fx-p-sent-1']);
  });
});
