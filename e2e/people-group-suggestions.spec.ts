/**
 * refresh-people-and-suggest-groups end to end, on an owned temporary profile: People opens on Favorites, People tools
 * stays compact, Settings › People enables suggestions for the selected backend, an explicit Retry runs one analysis,
 * and the user edits a suggested Group, chooses its priority and creates it once. The draft survives navigation and a
 * reload, a refused creation keeps the edits, and removing a suggestion's evidence makes it unavailable.
 *
 * The Gmail fixture (BRIEF_GMAIL_FIXTURE=1) supplies held mail dated relative to now. The model is a scripted
 * OpenAI-compatible server on loopback, reached through the existing llama-server address setting
 * (BRIEF_LLM_LLAMACPP_URL) with Bonsai selected: no model stub ships in the app and no product flag is added. It answers
 * with groups made only from the references Brief sent, and it records every request.
 */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { assertStoppedTestProfile, createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { ScriptedModel, text, type ChatRequest } from './helpers/scriptedModel';

test('imported Contact Favorites stay removed in Brief after source refresh and relaunch', async () => {
  const profile = createTestProfile();
  const sync = (phase: 'seed' | 'refresh') =>
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/vite-node/vite-node.mjs'),
        resolve('e2e/helpers/contactFavoriteFixtureRuntime.ts'),
        assertStoppedTestProfile(profile.profileDir),
        phase,
      ],
      { windowsHide: true, timeout: 30_000 },
    );
  const sourceStarCount = () => {
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
    try {
      return db
        .prepare(
          `SELECT COUNT(*) FROM contact_imported_group_members m JOIN contact_imported_groups g
           ON g.account_id=m.account_id AND g.native_group_id=m.native_group_id
           WHERE g.native_group_id='contactGroups/starred' AND g.is_favorite=1 AND m.native_contact_key='people/starred-card'`,
        )
        .pluck()
        .get();
    } finally {
      db.close();
    }
  };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async () => {
    app = await launchServices(profile.profileDir, {});
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    return page;
  };
  const go = (page: Page, hash: string) =>
    page.evaluate((next) => {
      location.hash = next;
    }, hash);
  // People Favorites is the Favorites scope of All contacts (restructure-people-three-tabs).
  const peopleFavorites = (page: Page) => page.getByTestId('people-list').locator('a[data-contact-id]');
  const rail = (page: Page, href: string) => page.getByTestId('chat-favorite-list').locator(`a[href="${href}"]`);

  try {
    sync('seed');
    let page = await launch();
    await go(page, '#/contacts?view=all&group=favorites');
    const person = peopleFavorites(page);
    await expect(person).toHaveCount(1);
    const href = (await person.getAttribute('href'))!;

    await expect(rail(page, href)).toBeVisible();
    await go(page, '#/chat/favorites');
    await expect(page.getByText('Google Contacts favorite', { exact: true })).toBeVisible();
    await go(page, '#/contacts?view=all&group=favorites');
    await person.click();
    await page.getByRole('button', { name: 'Remove favorite', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add favorite', exact: true })).toBeEnabled();
    await expect(rail(page, href)).toHaveCount(0);
    await go(page, '#/contacts?view=all&group=favorites');
    await expect(page.getByTestId('people-favorites-empty')).toBeVisible();
    expect(sourceStarCount()).toBe(1);

    await app!.close();
    app = undefined;
    sync('refresh');
    page = await launch();
    await go(page, '#/contacts?view=all&group=favorites');
    await expect(page.getByTestId('people-favorites-empty')).toBeVisible();
    await expect(page.locator('aside.sidebar .chat-rail-body')).toBeVisible();
    await expect(rail(page, href)).toHaveCount(0);
    expect(sourceStarCount()).toBe(1);
    await go(page, href);
    await page.getByRole('button', { name: 'Add favorite', exact: true }).click();
    await expect(rail(page, href)).toBeVisible();
    await go(page, '#/contacts?view=all&group=favorites');
    await expect(peopleFavorites(page)).toHaveCount(1);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

interface Data {
  candidates: Array<{ ref: string; name: string }>;
  records: Array<{ ref: string; parties: string[] }>;
}

/** The DATA block Brief sent; the model only ever repeats its references. */
function dataOf(request: ChatRequest): Data {
  const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
  return JSON.parse(user.slice(user.indexOf('{'))) as Data;
}

/** Two groups, each from candidates that appear in the records it cites. */
function groupsFrom(data: Data): string {
  const byName = (part: string) => data.candidates.find((c) => c.name.toLowerCase().includes(part.toLowerCase()))?.ref;
  const anna = byName('Anna');
  const bob = byName('Bob');
  const carol = byName('Carol');
  const cite = (...refs: Array<string | undefined>) =>
    data.records
      .filter((r) => refs.some((ref) => ref && r.parties.includes(ref)))
      .map((r) => r.ref)
      .slice(0, 5);
  const groups = [];
  if (anna && carol)
    groups.push({
      name: 'Partner project',
      reason: 'Anna and Carol plan the partner work.',
      members: [anna, carol],
      evidence: cite(anna, carol),
    });
  if (anna && bob)
    groups.push({
      name: 'Lunch crew',
      reason: 'Anna and Bob talk about lunch.',
      members: [anna, bob],
      evidence: cite(anna, bob),
    });
  return JSON.stringify({ groups });
}

test('People favorites, compact tools and an edited, prioritized suggested Group created once', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  const model = new ScriptedModel();
  model.script((request) => (request.tools?.length ? text('Not used') : text(groupsFrom(dataOf(request)))));
  await model.start();
  const env = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_LLM_LLAMACPP_URL: model.url };
  const read = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async (): Promise<Page> => {
    app = await launchServices(dir, env);
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  try {
    let page = await launch();
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'llamacpp' } }));
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count ?? 0,
          ),
        {
          timeout: 60_000,
        },
      )
      .toBeGreaterThan(3);

    // People opens without any model run; Identities is a header button (restructure-people-three-tabs).
    await go(page, '#/contacts?view=review');
    await expect(page.getByTestId('people-tabs').getByRole('tab', { selected: true })).toHaveText(/^Review/);
    await expect(page.getByTestId('people-identities')).toBeVisible();
    expect(model.requests).toHaveLength(0);

    // Settings › People: off on this profile; enabling discloses the local server and starts nothing by itself.
    await openSettings(page, 'people');
    const enabled = page.getByTestId('people-suggestions-enabled');
    await expect(enabled).not.toBeChecked();
    await expect(page.getByTestId('people-disclosure')).toContainText('this Mac');
    await enabled.click();
    await expect(enabled).toBeChecked();
    expect(model.requests).toHaveLength(0);
    // An explicit Retry runs one bounded, tool-free analysis.
    // The Contact projection may still be settling after the import: until it has people to offer, an analysis
    // reports insufficient evidence without calling the model, so Retry again until a request goes out.
    await expect
      .poll(
        async () => {
          if (model.requests.length === 0) await page.evaluate(() => window.brief.retryContactGroupSuggestions());
          return model.requests.length;
        },
        { timeout: 90_000, intervals: [2_000] },
      )
      .toBe(1);
    expect(model.requests[0]!.tools ?? []).toEqual([]);
    await expect
      .poll(() => read<{ n: number }>("SELECT count(*) n FROM contact_group_suggestions WHERE state='pending'").n, {
        timeout: 30_000,
      })
      .toBe(2);
    expect(read<{ n: number }>('SELECT count(*) n FROM contact_groups').n).toBe(0);

    // Review: rename, add Bob, remove Carol, choose Always.
    await go(page, '#/contacts?view=review');
    const suggested = page.locator('[data-review-section="suggested-groups"]');
    await expect(suggested).toContainText('Partner project');
    await suggested.getByRole('button', { name: /Partner project/ }).click();
    const review = page.getByTestId('group-suggestion-review');
    await review.getByTestId('suggestion-name').fill('Partners and lunch');
    await review.getByTestId('suggestion-name').blur();
    await review.getByTestId('suggestion-search').fill('bob');
    await review.getByRole('button', { name: /^Add bob/i }).click();
    await expect(review.getByTestId('suggestion-members')).toContainText('Added by you');
    await review.getByRole('button', { name: /^Remove carol/i }).click();
    await expect(review.getByTestId('suggestion-member-count')).toHaveText('2 members');
    await review
      .getByRole('group', { name: 'Priority for this group' })
      .getByRole('button', { name: 'Always' })
      .click();
    await expect(review.getByTestId('suggestion-priority-note')).toContainText('applies right away');

    // The draft survives navigation and a reload.
    await go(page, '#/contacts');
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await go(page, '#/contacts?view=review');
    await suggested.locator('[data-review-item]').first().waitFor();
    await suggested.getByRole('button', { name: /Partner project/ }).click();
    await expect(review.getByTestId('suggestion-name')).toHaveValue('Partners and lunch');
    await expect(review.getByTestId('suggestion-member-count')).toHaveText('2 members');
    await expect(
      review.getByRole('group', { name: 'Priority for this group' }).getByRole('button', { name: 'Always' }),
    ).toHaveAttribute('aria-pressed', 'true');

    // A refused creation keeps the edits; a new name then creates the Group once.
    await page.evaluate(() => window.brief.createContactGroup('Partners and lunch'));
    await review.getByTestId('suggestion-create').click();
    await expect(review.getByTestId('suggestion-problem')).toContainText('A group with that name exists');
    await expect(review.getByTestId('suggestion-member-count')).toHaveText('2 members');
    await review.getByTestId('suggestion-name').fill('Partner lunches');
    await review.getByTestId('suggestion-create').click();
    await expect(review.getByTestId('suggestion-receipt')).toHaveText(
      'Created Partner lunches with 2 members. Priority: Always.',
    );
    const group = read<{ id: string; level: string }>(
      "SELECT id,level FROM contact_groups WHERE name='Partner lunches'",
    );
    expect(group.level).toBe('forward');
    expect(read<{ n: number }>('SELECT count(*) n FROM contact_group_members WHERE group_id=?', group.id).n).toBe(2);
    expect(read<{ n: number }>('SELECT count(*) n FROM contact_profiles WHERE attention_override IS NOT NULL').n).toBe(
      0,
    );
    // The Group applies at once through the existing owners. These fixture senders are Unknown Contacts, so the Unknown
    // default still precedes Group inheritance, and membership never makes them known.
    const bob = read<{ contact_id: string }>(
      "SELECT contact_id FROM contact_identity_holders WHERE identity_value='bob@icloud.com'",
    ).contact_id;
    const contact = await page.evaluate((id) => window.brief.getContact(id), bob);
    expect(contact?.groups?.map((g) => g.name)).toContain('Partner lunches');
    expect(contact?.attention?.source).toEqual({ kind: 'unknown' });
    expect(contact?.status).toBe('unknown');

    // Removing the evidence of the other suggestion makes it unavailable; its draft stays.
    await review.getByRole('button', { name: 'Back to groups' }).click();
    const other = read<{ id: string }>("SELECT id FROM contact_group_suggestions WHERE name='Lunch crew'");
    const records = (
      await page.evaluate(
        async (id) => (await window.brief.getContactGroupSuggestion({ suggestionId: id }))?.evidence ?? [],
        other.id,
      )
    ).map((e) => e.recordId);
    for (const recordId of records) {
      const preview = await page.evaluate((id) => window.brief.sourceRecordDeletePreview({ recordId: id }), recordId);
      if (preview)
        await page.evaluate((p) => window.brief.sourceRecordDelete({ recordId: p.recordId, token: p.token }), preview);
    }
    await expect
      .poll(
        () =>
          page.evaluate(
            async (id) => (await window.brief.getContactGroupSuggestion({ suggestionId: id }))?.evidenceAvailable,
            other.id,
          ),
        {
          timeout: 30_000,
        },
      )
      .toBe(false);
    const detail = await page.evaluate((id) => window.brief.getContactGroupSuggestion({ suggestionId: id }), other.id);
    expect(detail?.reason).toBeNull();
    expect(detail?.draft.members.length).toBe(2);
    // The accepted Group survives the removal of its source evidence too.
    expect(read<{ level: string }>('SELECT level FROM contact_groups WHERE id=?', group.id).level).toBe('forward');
  } finally {
    await app?.close();
    await model.stop();
    profile.cleanup();
  }
});
