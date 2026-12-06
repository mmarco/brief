/**
 * Real-mode Obsidian check (add-obsidian-source task 11.3), opt-in:
 *
 *   BRIEF_OBSIDIAN_QA=1 BRIEF_OBSIDIAN_QA_VAULT="/path/to/vault" npx playwright test e2e/qa-real-obsidian.spec.ts
 *
 * Launches the unchanged shared Brief-Dev.app through LaunchServices with this
 * checkout's code and an owned, isolated profile (never the normal one);
 * BRIEF_OBSIDIAN_FIXTURE names the vault so no folder picker is needed. The
 * real vault is read-only: a listing of every file's bytes, times and name is
 * taken before and compared after, `.obsidian/` included, and no note is
 * edited. The live-edit timing runs on a temporary copy of the synthetic
 * fixture vault instead. Prints aggregates only: counts, durations, states.
 */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const VAULT = process.env.BRIEF_OBSIDIAN_QA_VAULT;
const BUNDLE = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
test.skip(
  process.env.BRIEF_OBSIDIAN_QA !== '1' || !VAULT,
  'Set BRIEF_OBSIDIAN_QA=1 and BRIEF_OBSIDIAN_QA_VAULT: this reads a real vault',
);

function listing(root: string): string {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = join(root, rel, name),
        s = statSync(path);
      if (s.isDirectory()) {
        out.push(`${join(rel, name)}/|${s.mtimeMs}`);
        walk(join(rel, name));
      } else
        out.push(
          `${join(rel, name)}|${s.size}|${s.mtimeMs}|${createHash('sha256').update(readFileSync(path)).digest('hex')}`,
        );
    }
  };
  walk('');
  // Compared, never printed: only its digest and size appear in the log.
  return out.join('\n');
}
const digest = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
const cdhash = (): string =>
  execFileSync('sh', ['-c', `codesign -dvvv "${BUNDLE}" 2>&1 | grep '^CDHash='`], { encoding: 'utf8' }).trim();

async function connectAndImport(page: Page): Promise<{ ms: number; summary: Record<string, unknown> }> {
  await page.waitForFunction(() => !!window.brief);
  const start = Date.now();
  await page.evaluate(() => window.brief.connectConnector('obsidian'));
  let summary: Record<string, unknown> | undefined;
  await expect
    .poll(
      async () => {
        summary = await page.evaluate(
          async () =>
            (await window.brief.inspectionSummaries()).find((s) => s.source === 'obsidian') as unknown as Record<
              string,
              unknown
            >,
        );
        return summary?.lastSuccess ?? null;
      },
      { timeout: 180_000, intervals: [250] },
    )
    .not.toBeNull();
  return { ms: Date.now() - start, summary: summary! };
}

test('real vault: import read-only, access, timings; a live edit on a fixture copy', async () => {
  test.setTimeout(420_000);
  const hashBefore = cdhash();
  const vault = realpathSync(VAULT!);
  const before = listing(vault);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-obsidian-qa-')));
  try {
    // ── The real vault ──────────────────────────────────────────────────────
    const real = await launchServices(join(dir, 'profile-real'), { BRIEF_OBSIDIAN_FIXTURE: vault });
    try {
      const page = await real.firstWindow();
      const { ms, summary } = await connectAndImport(page);
      console.log(
        '[obsidian-qa] real vault first import',
        JSON.stringify({
          ms,
          notes: summary.count,
          removed: summary.removedCount,
          excluded: summary.excludedCount,
          notDownloaded: summary.notDownloadedCount,
          failed: summary.failedCount,
          invalidExclusions: (summary.invalidExclusions as unknown[] | undefined)?.length ?? 0,
          access: summary.vaultAccess,
        }),
      );
      expect(summary.vaultAccess).toBe('connected');
      // A second, unchanged check.
      const again = Date.now();
      await page.evaluate(() => window.brief.connectConnector('obsidian'));
      await expect
        .poll(
          async () =>
            ((
              await page.evaluate(async () =>
                (await window.brief.inspectionSummaries()).find((s) => s.source === 'obsidian'),
              )
            )?.lastSuccess ?? 0) > again,
          { timeout: 60_000 },
        )
        .toBe(true);
      console.log('[obsidian-qa] real vault unchanged check ms', Date.now() - again);
    } finally {
      await real.close();
    }
    const after = listing(vault);
    console.log(
      '[obsidian-qa] real vault listing',
      JSON.stringify({ entries: before.split('\n').length, before: digest(before), after: digest(after) }),
    );
    expect(after).toBe(before);

    // ── A live edit, on a copy of the fixture vault ─────────────────────────
    const copy = join(dir, 'Fixture Copy');
    cpSync(join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'), copy, { recursive: true });
    const live = await launchServices(join(dir, 'profile-live'), { BRIEF_OBSIDIAN_FIXTURE: copy });
    try {
      const page = await live.firstWindow();
      await connectAndImport(page);
      const edited = Date.now();
      writeFileSync(join(copy, 'Projects', 'Budget.md'), '# Budget\n\nLive edit: the ocelotbudget line.');
      await expect
        .poll(async () => ((await page.evaluate(() => window.brief.search('ocelotbudget'))).sourceHits ?? []).length, {
          timeout: 150_000,
          intervals: [1000],
        })
        .toBeGreaterThan(0);
      console.log('[obsidian-qa] live edit visible in Search after ms', Date.now() - edited);
    } finally {
      await live.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    const hashAfter = cdhash();
    console.log('[obsidian-qa] bundle CDHash unchanged', hashBefore === hashAfter);
    expect(hashAfter).toBe(hashBefore);
  }
});
