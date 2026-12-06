import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { activateOutlookMail } from '../db/outlook-mail/outlookMailAccounts';
import { createOutlookGraph } from '../connectors/outlook-mail/graph-client';
import { createOutlookFixture, FIXTURE_PERSONAL } from '../connectors/outlook-mail/test-fixtures';
import { installDevFixtures } from './devFixturePort';
import { createDevFixtures } from './devFixtures';
import { runSourceSpec } from './sourceDispatch';
import { runOutlookMailSource } from './outlookMailSourceDriver';
import { beginStarDispatch, finishStarDispatch, setMessageStar } from '../db/stars/messageStars';

const NOW = Date.UTC(2026, 9, 13);
let db: Db;
let account: ReturnType<typeof activateOutlookMail>;
let fixture: ReturnType<typeof createOutlookFixture>;
beforeEach(() => {
  db = open(':memory:');
  account = activateOutlookMail(
    db,
    `9188040d-6c67-4c5b-b112-36a304b66dad:${FIXTURE_PERSONAL.address}`,
    FIXTURE_PERSONAL.address,
    NOW - 365 * 86_400_000,
  );
  fixture = createOutlookFixture({ now: () => NOW });
});
const graph = (expiresAtMs = NOW + 3_600_000, now = () => NOW) =>
  createOutlookGraph({
    accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
    expiresAtMs,
    fetchImpl: fixture.fetchImpl,
    now,
    sleep: async () => {},
  });
const keys = (): string[] =>
  (
    db.prepare("SELECT native_key k FROM source_records WHERE state='live' ORDER BY k").all() as Array<{ k: string }>
  ).map((r) => r.k);

describe('runOutlookMailSource', () => {
  // Value: protects=D6 end to end through the driver: the run's start fences the flag it reads against a star write
  // confirmed after it; fails_when=the driver does not hand its start to ingestion, or takes it after the reads;
  // why_new=complete-uat-ws03-chat-threads-stars 5.3; seam=the Outlook fixture's flag
  it('fences a flag it reads against a star write confirmed after its check started', async () => {
    const run = (at: number) =>
      runOutlookMailSource(db, graph(), account, {
        address: FIXTURE_PERSONAL.address,
        workDomains: [],
        signal: new AbortController().signal,
        now: () => at,
      });
    await run(NOW);
    const recordId = db
      .prepare("SELECT record_id FROM outlook_mail_messages WHERE message_id='fx-p-in-2'")
      .pluck()
      .get() as string;
    const star = () => db.prepare('SELECT sync FROM message_stars WHERE record_id=?').pluck().get(recordId);
    setMessageStar(db, recordId, true, true, NOW, true);
    beginStarDispatch(db, recordId, NOW);
    finishStarDispatch(db, recordId, 1, NOW + 100);
    // The message changes in Outlook (still unflagged): a check that started before the confirmation keeps the star.
    expect(fixture.stars.setFlag('fx-p-in-2', 'notFlagged')).toBe(true);
    await run(NOW + 50);
    expect(star()).toBe('synced');
    // A check that started after it makes Outlook's flag the truth again.
    expect(fixture.stars.setFlag('fx-p-in-2', 'notFlagged')).toBe(true);
    await run(NOW + 200);
    expect(star()).toBeUndefined();
  });
  it('imports the held folders within the window, saves every folder link, then downloads files', async () => {
    const filesRoot = mkdtempSync(join(tmpdir(), 'brief-outlook-files-'));
    const r = await runOutlookMailSource(db, graph(), account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      filesRoot,
      now: () => NOW,
    });
    expect(r.yielded).toBeFalsy();
    expect(keys()).toEqual(['fx-p-arch-1', 'fx-p-cl-1', 'fx-p-draft-1', 'fx-p-in-1', 'fx-p-in-2', 'fx-p-sent-1']);
    expect(db.prepare('SELECT count(*) n FROM outlook_mail_folders WHERE held=1 AND delta_link IS NULL').get()).toEqual(
      {
        n: 0,
      },
    );
    expect(db.prepare('SELECT state FROM outlook_mail_attachment_downloads ORDER BY state').all()).toEqual([
      { state: 'downloaded' },
      { state: 'downloaded' },
      { state: 'missing' },
    ]);
    expect(fixture.calls.some((c) => /junk|deleteditems/i.test(c) && c.includes('/messages'))).toBe(false);
  });
  it('yields during the folder-tree read when the token expires, and resumes there', async () => {
    let clock = NOW;
    const tick = () => (clock += 60_000);
    const first = await runOutlookMailSource(
      db,
      graph(NOW + 4 * 60_000, () => tick()),
      account,
      {
        address: FIXTURE_PERSONAL.address,
        workDomains: [],
        signal: new AbortController().signal,
        now: () => NOW,
      },
    );
    expect(first).toMatchObject({
      yielded: true,
      accountOutcomes: [{ state: 'yielded', errorCode: 'outlook-mail-token-expired' }],
    });
    const before = keys().length;
    await runOutlookMailSource(db, graph(), account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
    });
    expect(keys().length).toBeGreaterThanOrEqual(before);
    expect(keys()).toHaveLength(6);
  });
  it('a token that expires mid-walk keeps the pages and folder links it committed', async () => {
    // Expiry after 16 requests: Archive and Clients commit, then the Drafts message read finds the token expired.
    let requests = 0;
    const counting: typeof fetch = (input, init) => {
      requests++;
      return fixture.fetchImpl(input, init);
    };
    const expiring = createOutlookGraph({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: NOW + 3_600_000,
      fetchImpl: counting,
      now: () => (requests >= 16 ? NOW + 3_600_000 : NOW),
      sleep: async () => {},
    });
    const first = await runOutlookMailSource(db, expiring, account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
    });
    expect(first).toMatchObject({ yielded: true, accountOutcomes: [{ errorCode: 'outlook-mail-token-expired' }] });
    expect(keys()).toEqual(['fx-p-arch-1', 'fx-p-cl-1']);
    expect(
      db.prepare('SELECT folder_id FROM outlook_mail_folders WHERE delta_link IS NOT NULL ORDER BY folder_id').all(),
    ).toEqual([{ folder_id: 'fx-p-archive' }, { folder_id: 'fx-p-clients' }]);
    await runOutlookMailSource(db, graph(), account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
    });
    expect(keys()).toHaveLength(6);
    expect(db.prepare('SELECT max(revision) r FROM source_records').get()).toEqual({ r: 1 });
  });
  it('saves a committed folder link at its next start when a crash lost it (D143)', async () => {
    const crash = runOutlookMailSource(db, graph(), account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      afterAccept: async (envelope, committed) => {
        if (committed && (envelope.checkpoint as { saved?: unknown } | null)?.saved) throw new Error('crash');
      },
    });
    await expect(crash).rejects.toThrow('crash');
    // The crash came between the commit and the link's write.
    db.prepare("UPDATE outlook_mail_folders SET delta_link=NULL WHERE folder_id='fx-p-archive'").run();
    const archiveLink = (): unknown =>
      (
        db.prepare("SELECT delta_link FROM outlook_mail_folders WHERE folder_id='fx-p-archive'").get() as {
          delta_link: string | null;
        }
      ).delta_link;
    let atFirstPage: unknown = 'not reached';
    await runOutlookMailSource(db, graph(), account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      // Before any envelope of this run is accepted, the start of the run has already restored the link.
      beforeAccept: async () => {
        if (atFirstPage === 'not reached') atFirstPage = archiveLink();
      },
    });
    expect(atFirstPage).toEqual(expect.stringContaining('fx-p-archive'));
    expect(db.prepare('SELECT count(*) n FROM outlook_mail_folders WHERE held=1 AND delta_link IS NULL').get()).toEqual(
      {
        n: 0,
      },
    );
    expect(fixture.calls.filter((c) => c.endsWith('/fx-p-archive/messages/delta'))).toHaveLength(1);
  });
  it('a run-ending rate limit stops the run with its code, keeping the pages it committed', async () => {
    const limited: typeof fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/fx-p-drafts/messages/delta'))
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'TooManyRequests', message: 'TooManyRequests' } }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '120' },
          }),
        );
      return fixture.fetchImpl(input, init);
    };
    const g = createOutlookGraph({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: NOW + 3_600_000,
      fetchImpl: limited,
      now: () => NOW,
      sleep: async () => {},
    });
    await expect(
      runOutlookMailSource(db, g, account, {
        address: FIXTURE_PERSONAL.address,
        workDomains: [],
        signal: new AbortController().signal,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'outlook-mail-rate-limited' });
    expect(keys()).toEqual(['fx-p-arch-1', 'fx-p-cl-1']);
  });
  it('refuses a second concurrent run for the same account', async () => {
    const a = runOutlookMailSource(db, graph(), account, {
      address: FIXTURE_PERSONAL.address,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
    });
    await expect(
      runOutlookMailSource(db, graph(), account, {
        address: FIXTURE_PERSONAL.address,
        workDomains: [],
        signal: new AbortController().signal,
        now: () => NOW,
      }),
    ).rejects.toThrow('outlook-mail-import-already-running');
    await a;
  });
});

describe('the outlook-mail dispatch', () => {
  it('builds the Graph client over the dev fixture and runs the driver', async () => {
    installDevFixtures(createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv));
    try {
      const profile = mkdtempSync(join(tmpdir(), 'brief-outlook-dispatch-'));
      const outcome = await runSourceSpec(
        db,
        join(profile, 'brief.db'),
        {
          kind: 'outlook-mail',
          sourceAccount: account,
          address: FIXTURE_PERSONAL.address,
          fixture: true,
          accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
          expiresAtMs: Date.now() + 3_600_000,
          workDomains: [],
          step: 'metadata',
        },
        {
          signal: new AbortController().signal,
          phoneRegion: 'US',
          onTokens: () => undefined,
          fetchFor: () => fetch,
          loadCalendarNative: () => {
            throw new Error('unused');
          },
          loadContactsNative: () => {
            throw new Error('unused');
          },
        },
      );
      expect(outcome).toMatchObject({ type: 'backfill', result: { accountOutcomes: [{ state: 'completed' }] } });
      expect(keys()).toEqual(['fx-p-arch-1', 'fx-p-cl-1', 'fx-p-draft-1', 'fx-p-in-1', 'fx-p-in-2', 'fx-p-sent-1']);
    } finally {
      installDevFixtures(null);
    }
  });
});
