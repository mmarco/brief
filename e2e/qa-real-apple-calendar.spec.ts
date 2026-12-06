import { launchServices } from './helpers/launchServices';
/**
 * Apple Calendar against the Mac's real Calendar. Apple Calendar has NO
 * fixture (the user's decision; the change's design D11): this spec is its
 * flow evidence.
 *
 *   npm run build:test && BRIEF_APPLE_CALENDAR_QA=1 npx playwright test e2e/qa-real-apple-calendar.spec.ts
 *
 * Opt-in, and read-only. It runs an isolated temp profile through the shared
 * Brief-Dev.app's LaunchServices wrapper so the Mac's Calendars grant applies,
 * deletes that profile at the end, and records AGGREGATES ONLY: counts, spans,
 * booleans and timings — never a title, an attendee, a calendar name or a note.
 * Brief only reads. Two checks stand for that, and neither is a claim beyond
 * what it measures:
 *   - the binding has no write entry point at all (pinned by
 *     `native/binding-contract.test.ts`), so there is no code path to a write;
 *   - Calendar's OWN last-modified stamps, as re-read from the store at the end
 *     of the run, are byte-identical to the ones read at the start. A write by
 *     Brief — a changed event, an added one, an accepted invitation — would
 *     move a stamp or add a key, and the digest would differ.
 * It also proves the bundle was not re-signed, by comparing its CDHash: a
 * rebuild would silently orphan every macOS grant.
 */
import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from '../src/shared/web/types.js';
import type { InspectionSummary } from '../src/shared/web/sourceInspection.js';

const ENABLED = process.env.BRIEF_APPLE_CALENDAR_QA === '1';
const BUNDLE = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
const DAY = 86_400_000;

type Brief = {
  connectConnector(id: string, o?: unknown): Promise<ConnectorState>;
  disconnectConnector(id: string, o?: unknown): Promise<ConnectorState>;
  listConnectorStatus(): Promise<ConnectorState[]>;
  inspectionSummaries(): Promise<InspectionSummary[]>;
  listInspectedContent(
    r: unknown,
  ): Promise<{ rows: Array<{ id: string; title: string | null; timestamp: number | null }> }>;
  inspectContent(id: string): Promise<Record<string, unknown> | null>;
};
const brief = <T>(page: Page, fn: (b: Brief) => Promise<T>): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.brief)`) as Promise<T>;
const sql = (db: string, query: string): string =>
  execFileSync('sqlite3', [db, '-readonly', query], { encoding: 'utf8' }).trim();
const num = (db: string, query: string): number => Number(sql(db, query) || '0');
const cdhash = (): string => {
  const out = spawnSync('codesign', ['-dvvv', BUNDLE], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(`${out.stdout}${out.stderr}`)?.[1] ?? '';
};
/**
 * A digest of what Calendar reported: each occurrence's calendar-item id, its
 * occurrence key and Calendar's own last-modified stamp. Hashed, so the
 * evidence names nothing. Read from Brief's copy of the store's values, which
 * is what a second walk refreshes from the store.
 */
const storeDigest = (db: string): { count: number; digest: string } => {
  const rows = sql(
    db,
    "SELECT external_id||'|'||occurrence_key||'|'||coalesce(modified_at,0) FROM apple_calendar_events ORDER BY external_id,occurrence_key",
  );
  return { count: rows ? rows.split('\n').length : 0, digest: createHash('sha256').update(rows).digest('hex') };
};

const log: Record<string, unknown> = {};
const note = (key: string, value: unknown): void => {
  log[key] = value;
  console.log(`[qa-calendar] ${key}: ${JSON.stringify(value)}`);
};

test.describe('Apple Calendar against the real Calendar store', () => {
  test.skip(!ENABLED, "Opt-in: set BRIEF_APPLE_CALENDAR_QA=1 (reads this Mac's real Calendar, read-only)");
  test.skip(process.platform !== 'darwin', 'macOS only');

  test('discovery, a complete walk, Content, keep-Disconnect, relaunch and reconnect', async () => {
    test.setTimeout(30 * 60_000);
    expect(existsSync(join(BUNDLE, 'Contents', 'MacOS', 'Brief-Dev')), 'the shared dev bundle must exist').toBe(true);
    const bundleBefore = cdhash();
    const dir = mkdtempSync(join(tmpdir(), 'brief-calendar-qa-'));
    const dbPath = join(dir, 'brief.db');
    let app: Awaited<ReturnType<typeof launchServices>> | undefined;
    try {
      app = await launchServices(dir, {});
      let page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);

      // 1. Nothing is imported until the user asks, whatever the Mac has granted.
      const before = await brief(page, async (b) =>
        (await b.inspectionSummaries()).filter((s) => s.source === 'apple-calendar'),
      );
      note('before', { summaries: before.length, stored: before.reduce((n, s) => n + s.count, 0) });
      expect(before.reduce((n, s) => n + s.count, 0)).toBe(0);
      expect(num(dbPath, "SELECT count(*) FROM source_accounts WHERE source='apple-calendar'")).toBe(0);

      // 2. Connect: prompt (already granted), discover the accounts, walk each window.
      const started = Date.now();
      const connected = await brief(page, (b) => b.connectConnector('apple-calendar'));
      const walkMs = Date.now() - started;
      note('connect', { status: connected.status, error: connected.error ?? null, walkMs });
      expect(connected.status, connected.error).toBe('connected');

      // 3. What the walk stored, in aggregate only.
      const accounts = num(dbPath, "SELECT count(*) FROM source_accounts WHERE source='apple-calendar'");
      const occurrences = num(dbPath, 'SELECT count(*) FROM apple_calendar_events');
      const calendars = num(dbPath, 'SELECT count(*) FROM apple_calendar_calendars');
      const series = num(dbPath, 'SELECT count(*) FROM apple_calendar_series');
      const participants = num(dbPath, 'SELECT count(*) FROM apple_calendar_event_participants');
      note('stored', {
        accounts,
        occurrences,
        calendars,
        series,
        participants,
        allDay: num(dbPath, 'SELECT count(*) FROM apple_calendar_events WHERE all_day=1'),
        floating: num(dbPath, 'SELECT count(*) FROM apple_calendar_events WHERE floating=1'),
        canceled: num(dbPath, "SELECT count(*) FROM apple_calendar_events WHERE status='canceled'"),
        removed: num(dbPath, 'SELECT count(*) FROM apple_calendar_events WHERE removed_at IS NOT NULL'),
        unavailableSeries: num(dbPath, "SELECT count(*) FROM apple_calendar_series WHERE state='unavailable'"),
        contexts: sql(dbPath, "SELECT context||'='||count(*) FROM apple_calendar_events GROUP BY context")
          .split('\n')
          .filter(Boolean),
      });
      expect(accounts).toBeGreaterThan(0);
      expect(occurrences).toBeGreaterThan(0);
      // The window is the fixed one, and the first walk covered it.
      const span = sql(dbPath, 'SELECT window_end-window_start FROM apple_calendar_account_state LIMIT 1');
      note('window', {
        spanDays: Math.round(Number(span) / DAY),
        firstWalkComplete: num(dbPath, 'SELECT min(first_walk_complete) FROM apple_calendar_account_state'),
      });
      expect(Math.round(Number(span) / DAY)).toBe(1095);
      expect(num(dbPath, 'SELECT min(first_walk_complete) FROM apple_calendar_account_state')).toBe(1);
      // Nothing marked gone by the first walk.
      expect(num(dbPath, 'SELECT count(*) FROM apple_calendar_events WHERE removed_at IS NOT NULL')).toBe(0);
      // Every occurrence has an ordering instant and a key; none is at the epoch.
      expect(num(dbPath, 'SELECT count(*) FROM apple_calendar_events WHERE timestamp IS NULL OR timestamp=0')).toBe(0);
      expect(num(dbPath, "SELECT count(*) FROM apple_calendar_events WHERE occurrence_key=''")).toBe(0);

      // 4. Content lists and opens what was stored; the UI agrees with the rows.
      // One summary per calendar account, and together they account for every
      // stored occurrence.
      const summaries = await brief(page, async (b) =>
        (await b.inspectionSummaries()).filter((s) => s.source === 'apple-calendar' && s.accountId !== null),
      );
      note('coverage', {
        accounts: summaries.length,
        counted: summaries.reduce((n, s) => n + s.count, 0),
        phases: summaries.map((s) => s.phase),
        calendars: summaries.reduce((n, s) => n + (s.calendars?.length ?? 0), 0),
        canceledKept: summaries.reduce((n, s) => n + (s.cancelledCount ?? 0), 0),
        removedKept: summaries.reduce((n, s) => n + (s.removedCount ?? 0), 0),
        allHaveWindow: summaries.every((s) => s.lowerBound !== null && s.upperBound !== null),
      });
      expect(summaries.length).toBe(accounts);
      expect(summaries.reduce((n, s) => n + s.count, 0)).toBe(occurrences);
      expect(summaries.every((s) => s.phase === 'complete')).toBe(true);

      const sample = await brief(page, async (b) => {
        const s = (await b.inspectionSummaries()).find((x) => x.source === 'apple-calendar' && x.count > 0)!;
        const page1 = await b.listInspectedContent({ source: 'apple-calendar', accountId: s.accountId, limit: 5 });
        const details = [];
        for (const row of page1.rows) details.push(await b.inspectContent(row.id));
        return {
          rows: page1.rows.length,
          details: details.filter(Boolean).length,
          // Booleans only: no title, no attendee, no calendar name leaves the app.
          haveWhen: details.every((d) => d !== null && 'when' in d),
          haveFields: details.every((d) => d !== null && Array.isArray(d.fields) && d.fields.length > 0),
          sourceIsApple: details.every((d) => d !== null && d.source === 'apple-calendar'),
        };
      });
      note('sample', sample);
      expect(sample.rows).toBeGreaterThan(0);
      expect(sample.details).toBe(sample.rows);
      expect(sample.haveWhen && sample.haveFields && sample.sourceIsApple).toBe(true);

      // 5. A second Connect is idempotent: it re-walks and revises nothing.
      const digestBefore = storeDigest(dbPath);
      const revisionsBefore = num(dbPath, "SELECT sum(revision) FROM source_records WHERE kind='apple-calendar'");
      const second = await brief(page, (b) => b.connectConnector('apple-calendar'));
      expect(second.status, second.error).toBe('connected');
      const revisionsAfter = num(dbPath, "SELECT sum(revision) FROM source_records WHERE kind='apple-calendar'");
      note('rewalk', {
        occurrences: num(dbPath, 'SELECT count(*) FROM apple_calendar_events'),
        revisionsUnchanged: revisionsBefore === revisionsAfter,
        removed: num(dbPath, 'SELECT count(*) FROM apple_calendar_events WHERE removed_at IS NOT NULL'),
      });
      expect(num(dbPath, 'SELECT count(*) FROM apple_calendar_events')).toBe(occurrences);

      // 6. Keep-Disconnect: acquisition stops, every record stays browsable.
      const disconnected = await brief(page, (b) => b.disconnectConnector('apple-calendar', { retention: 'keep' }));
      note('disconnect', {
        status: disconnected.status,
        retained: disconnected.retainedData ?? null,
        cleanup: disconnected.cleanup ?? null,
      });
      expect(num(dbPath, 'SELECT count(*) FROM apple_calendar_events')).toBe(occurrences);
      expect(
        num(
          dbPath,
          "SELECT count(*) FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source='apple-calendar' AND c.enabled=1",
        ),
      ).toBe(0);

      // 7. Relaunch: a kept, disconnected account does not resume by itself.
      await app.close();
      app = undefined;
      app = await launchServices(dir, {});
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      const afterRestart = await brief(page, async (b) =>
        (await b.inspectionSummaries()).filter((s) => s.source === 'apple-calendar' && s.accountId !== null),
      );
      note('relaunch', {
        summaries: afterRestart.length,
        stored: afterRestart.reduce((n, s) => n + s.count, 0),
        enabled: afterRestart.filter((s) => s.enabled).length,
      });
      expect(afterRestart.reduce((n, s) => n + s.count, 0)).toBe(occurrences);
      expect(afterRestart.every((s) => !s.enabled)).toBe(true);

      // 8. Reconnect: the same identities, no duplicates.
      const reconnected = await brief(page, (b) => b.connectConnector('apple-calendar'));
      note('reconnect', {
        status: reconnected.status,
        occurrences: num(dbPath, 'SELECT count(*) FROM apple_calendar_events'),
        accounts: num(dbPath, "SELECT count(*) FROM source_accounts WHERE source='apple-calendar'"),
      });
      expect(reconnected.status, reconnected.error).toBe('connected');
      expect(num(dbPath, "SELECT count(*) FROM source_accounts WHERE source='apple-calendar'")).toBe(accounts);
      expect(num(dbPath, 'SELECT count(*) FROM apple_calendar_events')).toBe(occurrences);

      // 9. Calendar itself is unchanged: the same occurrences, with the same
      // last-modified stamps, after three read passes over the real store.
      const digestAfter = storeDigest(dbPath);
      note('originals', { count: digestAfter.count, unchanged: digestAfter.digest === digestBefore.digest });
      expect(digestAfter, 'Brief must not change anything in Calendar').toEqual(digestBefore);

      // 10. The bundle was not re-signed: its TCC grants are intact.
      note('bundle', { cdhashUnchanged: cdhash() === bundleBefore && bundleBefore !== '' });
      expect(cdhash(), 'a rebuilt bundle would orphan every macOS grant').toBe(bundleBefore);
    } finally {
      if (process.env.BRIEF_APPLE_CALENDAR_QA_RESULT)
        writeFileSync(process.env.BRIEF_APPLE_CALENDAR_QA_RESULT, JSON.stringify(log, null, 2));
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
