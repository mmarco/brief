/** Sidebar-only acceptance on an owned real-data snapshot; never submits Ask or acquires provider data. */
import { test, expect, _electron as electron } from '@playwright/test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { expectContextGeometry, expectBriefHeadingGeometry } from './helpers/sidebarGeometry';
const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
/**
 * Stock Electron on macOS and Linux; the Windows launcher on Windows. launchServices opens the shared Brief-Dev.app on
 * macOS, which a test never launches (add-browser-session-sources task 17).
 */
const launch = (dir: string, env: Record<string, string>) =>
  process.platform === 'win32'
    ? launchServices(dir, env)
    : electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: Object.fromEntries(
          Object.entries({ ...process.env, ...env }).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        ),
        timeout: 30_000,
      });
test('real sidebar keeps complete context bounds, Brief launch selection and the newest 15 locally named DMs', async () => {
  test.skip(!snapshot, 'Owned consistent real-data snapshot required');
  test.setTimeout(240000);
  for (const flag of [
    'BRIEF_GMAIL_FIXTURE',
    'BRIEF_IMESSAGE_FIXTURE',
    'BRIEF_APPLE_MAIL_FIXTURE',
    'BRIEF_APPLE_NOTES_FIXTURE',
    'BRIEF_CONTACTS_FIXTURE',
    'BRIEF_WHATSAPP_FIXTURE',
    'BRIEF_OBSIDIAN_FIXTURE',
    'BRIEF_SLACK_FIXTURE',
  ])
    expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!,
    meta = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8'));
  expect(meta.quickCheck).toBe('ok');
  const signature = () => {
    const r = spawnSync(
      'codesign',
      ['-dvvv', `${process.env.HOME}/Library/Application Support/Brief-Dev/Brief-Dev.app`],
      { encoding: 'utf8' },
    );
    return /CDHash=([0-9a-f]+)/.exec(r.stdout + r.stderr)?.[1];
  };
  const before = signature();
  expect(before).toBeTruthy();
  const run = mkdtempSync(join(tmpdir(), 'brief-left-nav-real-run-')),
    evidence = join(prepared, 'evidence');
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    copyFileSync(join(prepared, 'brief.db'), join(run, 'brief.db'));
    copyFileSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    const db = new Database(join(run, 'brief.db'));
    db.prepare('UPDATE source_connections SET enabled=0').run();
    db.close();
    app = await launch(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief, null, { timeout: 120000 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.chat-mode-tabs .active')).toContainText('Brief');
    await expect(page.locator('.sidebar__nav a[href="#/"]')).toHaveAttribute('aria-current', 'page');
    const savedBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    expect(savedBefore.rows.length).toBeGreaterThan(0);
    await expectBriefHeadingGeometry(page.locator('aside.sidebar'));
    await page.screenshot({ path: join(evidence, 'left-nav-real-brief-first-date.png') });
    await page.locator('.chat-mode-tabs').getByRole('button', { name: 'Chat', exact: true }).click();
    await page.evaluate(() =>
      window.brief.setChatNavigation({
        mode: 'chat',
        sources: ['slack', 'whatsapp', 'imessage'],
        hiddenAccountIds: [],
      }),
    );
    const scope = {
      sources: ['slack', 'whatsapp', 'imessage'] as Array<'slack' | 'whatsapp' | 'imessage'>,
      accountIds: [],
    };
    const recent = await page.evaluate((scope) => window.brief.chatRecentDirects(scope), scope);
    expect(recent.length).toBeLessThanOrEqual(15);
    expect(recent.length).toBeGreaterThan(0);
    await expect(page.getByTestId('chat-recent-directs').locator('a')).toHaveCount(recent.length);
    await page.getByTestId('chat-recent-directs').locator('a').last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(evidence, 'left-nav-real-recent-dms.png') });
    const held = new Database(join(run, 'brief.db'), { readonly: true });
    let aggregate: Record<string, unknown>;
    try {
      const parts = [
        "SELECT 'slack' source,m.account_id account,m.conversation_id native,CAST(substr(m.ts,1,instr(m.ts,'.')-1) AS INTEGER)*1000000+CAST(substr(m.ts,instr(m.ts,'.')+1) AS INTEGER) clock FROM slack_messages m JOIN slack_conversations c ON c.account_id=m.account_id AND c.conversation_id=m.conversation_id WHERE c.kind IN ('im','mpim') AND m.system=0",
        "SELECT 'whatsapp' source,m.account_id account,m.chat_jid native,m.timestamp*1000 clock FROM whatsapp_messages m WHERE 1",
        "SELECT 'imessage' source,m.account_id account,m.chat_guid native,m.timestamp*1000 clock FROM imessage_messages m WHERE 1",
      ].map((sql) =>
        sql.replace(
          ' WHERE ',
          " JOIN source_records r ON r.id=m.record_id AND r.state='live' JOIN source_connections sc ON sc.account_id=m.account_id AND sc.phase NOT IN ('deleting','disconnecting') WHERE ",
        ),
      );
      const expected = held
        .prepare(
          `SELECT json_array(source,account,native) key,max(clock) latest FROM (${parts.join(' UNION ALL ')}) GROUP BY source,account,native ORDER BY latest DESC,key LIMIT 15`,
        )
        .all() as Array<{ key: string }>;
      expect(recent.map((c) => JSON.stringify([c.source, c.accountId, c.nativeConversationId]))).toEqual(
        expected.map((r) => r.key),
      );
      const sources: Record<string, { conversations: number; recent: number }> = {};
      for (const source of scope.sources) {
        const rows = await page.evaluate(
          (source) => window.brief.chatRecentDirects({ sources: [source], accountIds: [] }),
          source,
        );
        sources[source] = { conversations: rows.length, recent: recent.filter((c) => c.source === source).length };
        expect(rows.length).toBeGreaterThan(0);
      }
      const slack = await page.evaluate(() => window.brief.chatRecentDirects({ sources: ['slack'], accountIds: [] }));
      const directs = slack.filter((c) => c.kind === 'direct');
      expect(directs.length).toBeGreaterThan(0);
      const named = directs.filter((c) => !/^([UDG][A-Z0-9]+|slack:)/i.test(c.label)).length;
      expect(named).toBeGreaterThan(0);
      const groups = held
        .prepare(
          `SELECT c.account_id account,c.conversation_id native FROM slack_conversations c JOIN source_connections sc ON sc.account_id=c.account_id AND sc.phase NOT IN ('deleting','disconnecting')
  WHERE c.kind='mpim' AND (lower(c.name) LIKE 'mpdm-%' OR lower(c.name) LIKE 'mdmm-%') AND EXISTS(SELECT 1 FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=c.account_id AND m.conversation_id=c.conversation_id AND m.system=0 AND json_array_length(m.members_json)>1) ORDER BY c.account_id,c.conversation_id LIMIT 5`,
        )
        .all() as Array<{ account: string; native: string }>;
      expect(groups.length).toBeGreaterThan(0);
      let namedGroups = 0;
      for (const group of groups) {
        const history = await page.evaluate(
          (group) =>
            window.brief.chatHistory({
              conversation: { source: 'slack', accountId: group.account, nativeConversationId: group.native },
              limit: 1,
            }),
          group,
        );
        expect(history.conversation.label).not.toMatch(/^(mpdm|mdmm)-/i);
        if (history.conversation.label !== group.native) namedGroups++;
      }
      expect(namedGroups).toBeGreaterThan(0);
      aggregate = {
        sources,
        allRecent: recent.length,
        slackDirects: directs.length,
        slackNamed: named,
        groupSamples: groups.length,
        groupSamplesNamed: namedGroups,
        briefFirstHeadingGap: 24,
        exactOrder: true,
        acquisitionDisabled: true,
        askSubmitted: false,
      };
    } finally {
      held.close();
    }
    await page.locator('.chat-mode-tabs').getByRole('link', { name: 'Brief', exact: true }).click();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => {
        localStorage.setItem('brief.appearance', theme);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, theme);
      await expectContextGeometry(page.locator('aside.sidebar'));
      await expectBriefHeadingGeometry(page.locator('aside.sidebar'));
      await page.screenshot({ path: join(evidence, `left-nav-real-desktop-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 520 });
    await expectContextGeometry(page.locator('aside.sidebar'));
    await expectBriefHeadingGeometry(page.locator('aside.sidebar'));
    await page.screenshot({ path: join(evidence, 'left-nav-real-short.png') });
    await page.setViewportSize({ width: 900, height: 900 });
    await page.getByTestId('shell-nav-toggle').click();
    await expectContextGeometry(page.getByTestId('shell-sidebar'));
    await expectBriefHeadingGeometry(page.getByTestId('shell-sidebar'));
    await page.screenshot({ path: join(evidence, 'left-nav-real-compact.png') });
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2);
    });
    await page.getByTestId('shell-nav-toggle').click();
    await expectContextGeometry(page.getByTestId('shell-sidebar'));
    await expectBriefHeadingGeometry(page.getByTestId('shell-sidebar'));
    await page.screenshot({ path: join(evidence, 'left-nav-real-200-percent.png') });
    expect(await page.evaluate(() => window.brief.listChats({ cursor: null }))).toEqual(savedBefore);
    expect(signature()).toBe(before);
    writeFileSync(
      join(evidence, 'left-nav-real-acceptance.json'),
      JSON.stringify({ ...aggregate, quickCheck: meta.quickCheck, sharedBundleHashUnchanged: true }, null, 2),
      { mode: 0o600 },
    );
    console.log(
      'Real sidebar acceptance passed: populated Slack, WhatsApp and iMessage; exact recent ordering, available names and complete geometry. Private evidence retained.',
    );
  } finally {
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});
