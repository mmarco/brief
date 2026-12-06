import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { assertAttachmentNames } from './helpers/attachmentNames';
/**
 * WhatsApp end to end (add-whatsapp-source) against the spawned wacli fixture
 * stub (BRIEF_WHATSAPP_FIXTURE=1): link through the Settings dialog, import,
 * Content, media downloads, a Contact shared with the iMessage fixture,
 * changes arriving at the next launch (an edit, a reaction removal, a
 * deletion), a second number, a revoked link and Link again, and Disconnect
 * deleting the helper store while the messages stay. Owned temporary
 * profile; the dev bundle is not involved.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectInProcess } from '../src/mcp/inProcess';
import { openContent, openSettings } from './helpers/settings';

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
const FIRST_IMPORT = 1211;

test('WhatsApp: link, import, Content, media, Contacts, changes, a second number, Link again and Disconnect', async () => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true, now: Number(ANCHOR) });
  let app: ElectronApplication | undefined;
  const launch = async (env: Record<string, string> = {}): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_WHATSAPP_FIXTURE: '1',
        WACLI_STUB_NOW: ANCHOR,
        WACLI_STUB_QR_MS: '400',
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: ANCHOR,
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        ...env,
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const relaunch = async (env: Record<string, string> = {}): Promise<Page> => {
    await app?.close();
    return launch(env);
  };
  const q = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => q<{ n: number }>(sql, ...args).n;
  const summaries = (page: Page) =>
    page.evaluate(async () => (await window.brief.inspectionSummaries()).filter((s) => s.source === 'whatsapp'));
  // Ask's real MCP tools over the owned profile; Search uses Electron's actual
  // retrieval worker. No model or provider account is required for this boundary check.
  /**
   * retain-deleted-source-records: a message deleted at source stays in Search and in Ask's tools as the last version
   * Brief imported, labelled Deleted at source, until the user deletes it from Brief.
   */
  const assertRetainedRetrieval = async (page: Page, id: string): Promise<void> => {
    await expect
      .poll(
        async () =>
          ((await page.evaluate(() => window.brief.search('Family lunch'))).sourceHits ?? []).find(
            (h) => h.recordId === id,
          )?.sourceStatus.state ?? null,
        { timeout: 60_000 },
      )
      .toBe('deleted-at-source');
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const tools = await connectInProcess({
      db,
      now: Date.now,
      zone: 'America/New_York',
      region: 'US',
      retrieval: () => ({
        query: (request) => page.evaluate((r) => window.brief.sourceSearch(r), request),
        status: () => page.evaluate(() => window.brief.sourceSearchStatus()),
      }),
    });
    try {
      const read = await tools.call('get_record', { ids: [id] });
      expect(read.ok).toBe(true);
      expect(read.sent.map((s) => s.entry.contentId)).toContain(id);
      expect(read.text).toContain('Deleted at source');
      for (const [name, args] of [
        ['search', { query: 'Family lunch' }],
        ['list_records', { sources: ['whatsapp'] }],
      ] as const) {
        const result = await tools.call(name, args);
        expect(result.ok).toBe(true);
        expect(result.sent.map((s) => s.entry.contentId)).toContain(id);
      }
      // Active views stay current-only: the Inbox listing leaves it out.
      const inbox = await tools.call('list_records', { sources: ['whatsapp'], inbox: true });
      expect(inbox.ok).toBe(true);
      expect(inbox.sent.map((s) => s.entry.contentId)).not.toContain(id);
    } finally {
      await tools.close();
      db.close();
    }
  };
  const storeDirs = (): string[] => {
    const root = join(dir, 'whatsapp', 'stores');
    return existsSync(root)
      ? readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'wacli.db')))
          .map((entry) => entry.name)
      : [];
  };
  const addAccount = async (page: Page, expected: string): Promise<void> => {
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    const dialog = page.getByTestId('whatsapp-pair-dialog');
    await expect(dialog.getByTestId('whatsapp-unofficial-notice')).toContainText(
      'not affiliated with WhatsApp or Meta',
    );
    await expect(dialog.getByTestId('whatsapp-qr')).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByTestId('whatsapp-linked')).toContainText(expected, { timeout: 30_000 });
    await dialog.getByTestId('whatsapp-pair-close').click();
  };
  try {
    let page = await launch();
    // ── Link through the dialog, then the first import ─────────────────────
    await addAccount(page, '+14155552699');
    await expect.poll(async () => (await summaries(page))[0]?.count, { timeout: 60_000 }).toBe(FIRST_IMPORT);
    // wacli's chat list names Family after a member (the fixture drifts it, as real wacli does); Brief shows the subject.
    expect(n("SELECT count(*) n FROM whatsapp_chats WHERE kind='group' AND name='Family'")).toBe(1);
    // A row names its chat once the Contact projection has reached the record, so this polls.
    const accountId = (await summaries(page))[0]!.accountId!;
    const groupChatNames = () =>
      page.evaluate(async (accountId) => {
        const names = new Set<string>();
        let cursor: string | undefined;
        do {
          const list = await window.brief.listInspectedContent({
            source: 'whatsapp',
            accountId,
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          for (const row of list.rows) if (row.who?.kind === 'group' && row.who.name) names.add(row.who.name);
          cursor = list.nextCursor ?? undefined;
        } while (cursor);
        return [...names].sort();
      }, accountId);
    await expect.poll(groupChatNames, { timeout: 60_000 }).toEqual(['Book club', 'Family']);
    await expect
      .poll(
        async () => {
          const s = (await summaries(page))[0];
          return [s?.storedAttachments, s?.unavailableAttachments, s?.pendingAttachments];
        },
        { timeout: 60_000 },
      )
      .toEqual([2, 3, 0]);
    expect(storeDirs()).toHaveLength(1);
    await assertAttachmentNames(app, page, dir, 'whatsapp');
    expect(n("SELECT count(*) n FROM whatsapp_messages WHERE message_id='ana-old'")).toBe(0);
    expect(
      n(
        "SELECT count(*) n FROM whatsapp_messages m JOIN whatsapp_chats c ON c.account_id=m.account_id AND c.chat_jid=m.chat_jid WHERE c.name='Local news'",
      ),
    ).toBe(0);
    await expect(page.getByTestId('account-whatsapp-whatsapp:+14155552699')).toBeVisible();

    // ── Content: list, open, parties, media states ──────────────────────────
    await openContent(page);
    await page.getByRole('tab', { name: /^WhatsApp/ }).click();
    await expect(page.getByText(`${FIRST_IMPORT.toLocaleString('en-US')} stored items`)).toBeVisible();
    await expect(page.getByTestId('whatsapp-media')).toContainText(
      '2 media downloaded · 0 pending · 3 unavailable from WhatsApp',
    );
    const photoId = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='ana-photo'").id;
    const detail = await page.evaluate((id) => window.brief.inspectContent(id), photoId);
    expect(detail).toMatchObject({
      source: 'whatsapp',
      chat: { name: 'Ana Silva', kind: 'direct' },
      bodyMd: 'the place',
      participants: [
        { role: 'sender', self: false, name: 'Ana Silva', address: '+14155551234' },
        { role: 'to', self: true, address: '+14155552699' },
      ],
      attachments: [{ mediaType: 'image', state: 'downloaded' }],
    });
    const videoId = q<{ id: string }>(
      "SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='ana-video'",
    ).id;
    await expect(page.evaluate((id) => window.brief.attachmentAction(id, 'retry'), videoId)).rejects.toThrow(
      /larger than WhatsApp allows/,
    );

    // ── An old small photo is tried during import, then waits for explicit phone recovery ───
    const olderId = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='book-0000'").id;
    const olderState = () =>
      q<{ s: string }>(
        "SELECT d.state s FROM whatsapp_attachment_downloads d JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='book-0000'",
      ).s;
    // Opening a Contact's conversation, older pages included, fetches no
    // media (redesign-contact-page, D106); thumbnails of local
    // photos are covered by e2e/contact-conversation.spec.ts.
    await expect
      .poll(
        () => n("SELECT count(DISTINCT contact_id) n FROM contact_identities WHERE identity_value='+14155551234'"),
        { timeout: 60_000 },
      )
      .toBe(1);
    const anaContact = q<{ id: string }>(
      "SELECT contact_id id FROM contact_identities WHERE identity_value='+14155551234'",
    ).id;
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      `/contact/${encodeURIComponent(anaContact)}`,
    );
    // WhatsApp rows render as source messages in the Contact's history.
    await expect(
      page.locator('[data-testid="contact-history"] .contact-conversation__source-message').first(),
    ).toBeVisible({ timeout: 30_000 });
    // Her WhatsApp messages are in the one conversation (the message box was removed, D107 reversed).
    await expect(page.getByTestId('contact-content')).toContainText('WhatsApp');
    for (let n = 0; n < 3 && (await page.getByRole('button', { name: 'Load older' }).isVisible()); n++) {
      await page.getByRole('button', { name: 'Load older' }).click();
      await expect(page.getByRole('button', { name: 'Loading older…' })).toHaveCount(0);
    }
    await expect.poll(olderState).toBe('unavailable');
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      `/content/${encodeURIComponent(olderId)}`,
    );
    await expect(page.getByTestId('whatsapp-media').getByRole('button', { name: 'Recover media' })).toBeVisible();
    expect(olderState()).toBe('unavailable');
    await page.getByTestId('whatsapp-media').getByRole('button', { name: 'Recover media' }).click();
    await expect(
      page
        .getByTestId('whatsapp-media')
        .getByRole('button', { name: process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder' }),
    ).toBeVisible({
      timeout: 30_000,
    });
    expect(olderState()).toBe('downloaded');
    await openContent(page);

    // ── Contacts: the same phone in iMessage and WhatsApp is one person ────
    if (process.platform !== 'win32')
      expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    await expect
      .poll(
        () =>
          n(`SELECT count(DISTINCT r.kind) n FROM source_participant_identifiers p JOIN source_records r ON r.id=p.record_id
      WHERE p.normalized_value='+14155551234' AND p.self=0`),
        { timeout: 60_000 },
      )
      .toBe(2);
    await expect
      .poll(
        () => n("SELECT count(DISTINCT contact_id) n FROM contact_identities WHERE identity_value='+14155551234'"),
        { timeout: 60_000 },
      )
      .toBe(1);
    expect(n("SELECT count(*) n FROM contact_identities WHERE identity_value='+14155552699'")).toBe(0);

    // ── Next launch: the sync brings an edit, a reaction removal and a deletion ──
    page = await relaunch();
    await assertAttachmentNames(app!, page, dir, 'whatsapp');
    await expect
      .poll(() => n("SELECT count(*) n FROM whatsapp_messages WHERE message_id='ana-3'"), { timeout: 60_000 })
      .toBe(1);
    expect(
      q<{ body: string; edited: number }>(
        "SELECT body, edited_at IS NOT NULL edited FROM whatsapp_messages WHERE message_id='ana-2'",
      ),
    ).toEqual({ body: 'Yes, 8:30pm', edited: 1 });
    expect(n('SELECT count(*) n FROM whatsapp_reactions')).toBe(0);
    const fam1 = q<{ id: string; body: string; reason: string }>(
      "SELECT record_id id, body, deletion_reason reason FROM whatsapp_messages WHERE message_id='fam-1'",
    );
    expect(fam1).toMatchObject({ body: '', reason: 'sender-deleted' });
    await openContent(page);
    await page.getByRole('tab', { name: /^WhatsApp/ }).click();
    await page.evaluate((id) => {
      location.hash = `#/content/${encodeURIComponent(id)}`;
    }, fam1.id);
    await expect(page.getByTestId('whatsapp-deleted')).toContainText('deleted by the sender for everyone');
    // retain-deleted-source-records: Brief keeps what it imported before the deletion, shown under the notice.
    await expect(page.getByText('Family lunch on Sunday?')).toBeVisible();
    await assertRetainedRetrieval(page, fam1.id);
    // Observe durable completion, then assert again: no timing-dependent revision mismatch.
    await expect
      .poll(() => n("SELECT count(*) n FROM source_projection_work WHERE target_id='rag' AND record_id=?", fam1.id), {
        timeout: 60_000,
      })
      .toBe(0);
    expect(n('SELECT count(*) n FROM rag_documents WHERE record_id=?', fam1.id)).toBe(1);
    await assertRetainedRetrieval(page, fam1.id);
    expect(
      n("SELECT count(*) n FROM source_record_lifecycle WHERE record_id=? AND state='deleted-at-source'", fam1.id),
    ).toBe(1);
    const retained = await page.evaluate((id) => window.brief.inspectContent(id), fam1.id);
    expect(retained).toMatchObject({ deleted: { reason: 'sender-deleted' } });
    expect((retained as { bodyMd?: string | null } | null)?.bodyMd ?? '').toContain('Family lunch on Sunday?');

    // ── A second number side by side, then deleted on its own ──────────────
    page = await relaunch({ WACLI_STUB_ACCOUNT: 'work' });
    await addAccount(page, '+14155552698');
    await expect.poll(async () => (await summaries(page)).length, { timeout: 30_000 }).toBe(2);
    const work = q<{ id: string }>("SELECT id FROM source_accounts WHERE account_key='whatsapp:+14155552698'").id;
    await expect
      .poll(() => n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', work), { timeout: 60_000 })
      .toBe(FIRST_IMPORT);
    const personalCount = n(
      "SELECT count(*) n FROM whatsapp_messages m JOIN source_accounts a ON a.id=m.account_id WHERE a.account_key='whatsapp:+14155552699'",
    );
    const result = await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'delete', accountId: id }),
      work,
    );
    expect(result.status).toBe('connected');
    await expect
      .poll(() => n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', work), { timeout: 60_000 })
      .toBe(0);
    expect(
      n(
        "SELECT count(*) n FROM whatsapp_messages m JOIN source_accounts a ON a.id=m.account_id WHERE a.account_key='whatsapp:+14155552699'",
      ),
    ).toBe(personalCount);
    expect(storeDirs()).toHaveLength(1);

    // ── The phone removes Brief: Link again, then records resume without duplicates ──
    page = await relaunch({ WACLI_STUB_SCENARIO: 'logged-out' });
    await openSettings(page, 'whatsapp');
    await expect(page.getByTestId('account-whatsapp-whatsapp:+14155552699')).toContainText('Link again needed', {
      timeout: 60_000,
    });
    page = await relaunch();
    await openSettings(page, 'whatsapp');
    await page.getByTestId('relink-whatsapp-whatsapp:+14155552699').click();
    await expect(page.getByTestId('whatsapp-linked')).toContainText('+14155552699', { timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    await expect(page.getByTestId('account-whatsapp-whatsapp:+14155552699')).not.toContainText('Link again needed', {
      timeout: 60_000,
    });
    expect(
      n(
        'SELECT count(*) n FROM (SELECT account_id,chat_jid,message_id FROM whatsapp_messages GROUP BY 1,2,3 HAVING count(*)>1)',
      ),
    ).toBe(0);

    // ── Disconnect with Keep: the helper store goes, the messages stay across a relaunch ──
    const personal = q<{ id: string }>("SELECT id FROM source_accounts WHERE account_key='whatsapp:+14155552699'").id;
    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'keep', accountId: id }),
      personal,
    );
    expect(storeDirs()).toEqual([]);
    page = await relaunch();
    expect(n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', personal)).toBeGreaterThan(FIRST_IMPORT);
    await openSettings(page, 'whatsapp');
    await expect(page.getByTestId('account-whatsapp-whatsapp:+14155552699')).toContainText(
      'Disconnected; imported messages kept',
    );
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

/**
 * Durable WhatsApp unread (complete-uat-ws02-inbox-unread-attention, inbox-membership "Messages and WhatsApp unread
 * starts once and lasts until read"): the first link fixes the account's unread start at link − 7 days, so Ana's
 * message from link − 6 d 23 h is unread and her messages from before the start are read. A relaunch and a Reimport
 * (a same-number link, which walks the store again) keep the start and the unread set. Durability over time is the
 * injected-`now` unit tests' (recordReadState.test.ts, inboxUnread.test.ts); there is no app clock seam.
 */
test('seven-day seed survives relaunch and Reimport', async () => {
  test.setTimeout(180_000);
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const dir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-seed-e2e-'));
  // The fixture dates Ana's question at its anchor − 2 days, her blank and revoked messages at the anchor − 3 days and
  // her expired photo at the anchor − 30 days. Anchored 4 d 23 h before the link, the question sits at link − 6 d 23 h.
  const anchor = String(Date.now() - (4 * DAY + 23 * HOUR));
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_WHATSAPP_FIXTURE: '1',
        WACLI_STUB_NOW: anchor,
        WACLI_STUB_QR_MS: '400',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const q = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const link = async (page: Page): Promise<void> => {
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    const dialog = page.getByTestId('whatsapp-pair-dialog');
    await expect(dialog.getByTestId('whatsapp-linked')).toContainText('+14155552699', { timeout: 30_000 });
    await dialog.getByTestId('whatsapp-pair-close').click();
  };
  /** Every record id an Inbox list for the account holds, paged; `unread` lists only the unread ones. */
  const listed = (page: Page, accountId: string, unread: boolean): Promise<string[]> =>
    page.evaluate(
      async ({ accountId, unread }) => {
        const ids: string[] = [];
        let cursor: string | undefined;
        do {
          const result = await window.brief.listInboxSource({
            source: 'whatsapp',
            accountId,
            limit: 50,
            ...(unread ? { unread: true } : {}),
            ...(cursor ? { cursor } : {}),
          });
          ids.push(...result.rows.map((r) => r.id));
          cursor = result.nextCursor ?? undefined;
        } while (cursor);
        return ids;
      },
      { accountId, unread },
    );
  const question = () =>
    q<{ id: string; timestamp: number }>(
      "SELECT record_id id,timestamp FROM whatsapp_messages WHERE message_id='ana-1'",
    );
  try {
    let page = await launch();
    await link(page);
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(async () =>
              (await window.brief.inspectionSummaries()).filter((s) => s.source === 'whatsapp'),
            )
          )[0]?.count,
        { timeout: 60_000 },
      )
      .toBe(FIRST_IMPORT);
    const accountId = q<{ id: string }>("SELECT id FROM source_accounts WHERE account_key='whatsapp:+14155552699'").id;
    const start = q<{ starts_at: number; origin: string; recorded_at: number }>(
      'SELECT starts_at,origin,recorded_at FROM chat_unread_starts WHERE account_id=?',
      accountId,
    );
    expect(start).toMatchObject({ origin: 'connect', starts_at: start.recorded_at - 7 * DAY });
    const ana = question();
    // Within an hour of the start on the right side, whatever the seconds the link took.
    expect(ana.timestamp - start.starts_at).toBeGreaterThan(50 * 60_000);
    expect(ana.timestamp - start.starts_at).toBeLessThan(HOUR + 5 * 60_000);
    const expectSeed = async (): Promise<void> => {
      const all = await listed(page, accountId, false);
      const unread = await listed(page, accountId, true);
      const timestampOf = (id: string) =>
        q<{ timestamp: number }>('SELECT timestamp FROM whatsapp_messages WHERE record_id=?', id).timestamp;
      // Ana's question is unread; every Inbox message from before the start reads read, and there are some.
      expect(unread).toContain(ana.id);
      const before = all.filter((id) => timestampOf(id) < start.starts_at);
      expect(before.length).toBeGreaterThan(0);
      for (const id of before) expect(unread).not.toContain(id);
      expect(unread.every((id) => timestampOf(id) >= start.starts_at)).toBe(true);
      // No Brief read choice was written to make it so.
      expect(q<{ n: number }>('SELECT count(*) n FROM record_read_state').n).toBe(0);
    };
    await expectSeed();

    // ── Relaunch: the start and the unread set are unchanged ──
    await app?.close();
    page = await launch();
    expect(q('SELECT starts_at,origin,recorded_at FROM chat_unread_starts WHERE account_id=?', accountId)).toEqual(
      start,
    );
    await expectSeed();

    // ── Reimport (link the same number again: a new store walked anew): still the same start ──
    await link(page);
    await expect
      .poll(
        () =>
          q<{ done: number | null }>(
            'SELECT walk_completed_at done FROM whatsapp_account_coverage WHERE account_id=?',
            accountId,
          ).done,
        { timeout: 60_000 },
      )
      .not.toBeNull();
    expect(q('SELECT starts_at,origin,recorded_at FROM chat_unread_starts WHERE account_id=?', accountId)).toEqual(
      start,
    );
    expect(q<{ n: number }>('SELECT count(*) n FROM chat_unread_starts').n).toBe(1);
    await expectSeed();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Reactions (add-emoji-reactions-and-picker 7.5) against the wacli fixture: the stub writes the user's own reaction
 * row after each acknowledged dispatch, and `.fixture-state.json` counts the dispatches (`briefReactions`).
 */
test('WhatsApp reactions: add, replace, remove, and react in a group', async () => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  let app: ElectronApplication | undefined;
  const q = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  /** Dispatches that reached the fake WhatsApp, from the stub's own count. */
  const dispatches = (): number => {
    const root = join(dir, 'whatsapp', 'stores');
    if (!existsSync(root)) return 0;
    return readdirSync(root).reduce((sum, name) => {
      const file = join(root, name, '.fixture-state.json');
      return (
        sum +
        (existsSync(file)
          ? ((JSON.parse(readFileSync(file, 'utf8')) as { briefReactions?: number }).briefReactions ?? 0)
          : 0)
      );
    }, 0);
  };
  const journal = (): number => q<{ n: number }>('SELECT count(*) n FROM message_reaction_requests').n;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_WHATSAPP_FIXTURE: '1',
        WACLI_STUB_NOW: ANCHOR,
        WACLI_STUB_QR_MS: '400',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    const dialog = page.getByTestId('whatsapp-pair-dialog');
    await expect(dialog.getByTestId('whatsapp-linked')).toContainText('+14155552699', { timeout: 30_000 });
    await dialog.getByTestId('whatsapp-pair-close').click();
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(async () =>
              (await window.brief.inspectionSummaries()).find((s) => s.source === 'whatsapp'),
            )
          )?.count,
        { timeout: 60_000 },
      )
      .toBe(FIRST_IMPORT);
    const recordOf = (messageId: string): string =>
      q<{ id: string }>('SELECT record_id id FROM whatsapp_messages WHERE message_id=?', messageId).id;
    const open = async (id: string): Promise<void> => {
      await page.evaluate((r) => {
        location.hash = `/content/${encodeURIComponent(r)}`;
      }, id);
      await expect(page.locator('.source-reader-actions')).toBeVisible({ timeout: 30_000 });
    };
    const ownChips = () => page.getByTestId('whatsapp-reactions').getByRole('button', { name: /, you reacted$/ });
    /** React from the record's toolbar: the picker opens, the search finds the emoji, the pick sends it. */
    const reactWith = async (search: string, name: string): Promise<void> => {
      const actions = page.locator('.source-reader-actions');
      await actions.hover();
      await actions.getByRole('button', { name: 'React', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search emoji' }).fill(search);
      await page.locator('.emoji-picker').getByRole('button', { name, exact: true }).click();
    };

    // ── Add ❤️ to Ana's direct message: one dispatch, one own chip, confirmed ──
    await open(recordOf('ana-photo'));
    expect(dispatches()).toBe(0);
    await reactWith('red heart', 'red heart');
    await expect(ownChips()).toHaveCount(1, { timeout: 30_000 });
    await expect(ownChips()).toHaveAccessibleName(/^1 reaction with ❤️, you reacted$/);
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    expect(dispatches()).toBe(1);

    // ── Replace it with 😂: one add, and still one own chip ────────────────
    await reactWith('face with tears of joy', 'face with tears of joy');
    await expect(ownChips()).toHaveAccessibleName(/^1 reaction with 😂, you reacted$/, { timeout: 30_000 });
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    await expect(ownChips()).toHaveCount(1);
    expect(dispatches()).toBe(2);

    // ── Remove it from its details: no own chip is left ────────────────────
    await ownChips().click();
    await page.getByRole('button', { name: 'Remove your reaction' }).click();
    await expect.poll(dispatches, { timeout: 30_000 }).toBe(3);
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    await expect(ownChips()).toHaveCount(0);

    // ── React to Ben's message in the Family group: that message only ──────
    const famId = recordOf('fam-2');
    await open(famId);
    await reactWith('thumbs up', 'thumbs up');
    await expect(ownChips()).toHaveAccessibleName(/^1 reaction with 👍, you reacted$/, { timeout: 30_000 });
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    expect(dispatches()).toBe(4);
    const detail = await page.evaluate((id) => window.brief.inspectContent(id), recordOf('ana-photo'));
    expect(detail && detail.source === 'whatsapp' ? detail.reactions.filter((r) => r.self) : null).toEqual([]);
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
