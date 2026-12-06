/**
 * read-contacts-through-identities: global Search shows each matched Contact
 * once however the person is typed — part of a name, the start of an email,
 * a phone number in any format — never a contact card as a row, and brings
 * back a person's messages that never name them. A split applies to the very
 * next search. Fixtures: Contacts (Anna's card holds +1 415 555 1234 and
 * anna@acme.example), iMessage (Anna texts from that number) and Gmail (a
 * different Anna Lopez at anna@example.com, a Contact of her own).
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchServices } from './helpers/launchServices';

const search = (page: Page, query: string) => page.evaluate((q) => window.brief.search(q), query);

test('Search lists each person once, however they are typed, with their messages', async () => {
  test.skip(process.platform !== 'darwin', 'Apple Contacts is macOS-only');
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-search-people-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, {
      BRIEF_CONTACTS_FIXTURE: '1',
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
      BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    for (const source of ['apple-contacts', 'imessage', 'gmail'] as const) {
      const result = await page.evaluate((source) => window.brief.connectConnector(source), source);
      expect(result.status, `${source}: ${result.error ?? ''}`).toBe('connected');
    }
    // Anna's texts indexed and her card's number projected as an identity.
    await expect
      .poll(
        async () => {
          const out = await search(page, '(415) 555-1234');
          return (
            out.contacts.length === 1 && (out.sourceHits ?? []).some((h) => h.source === 'imessage' && h.via?.length)
          );
        },
        { timeout: 90_000 },
      )
      .toBe(true);

    const byPhone = await search(page, '(415) 555-1234');
    const anna = byPhone.contacts[0]!;
    expect(anna.displayName).toContain('Anna');
    expect(anna.matched).toEqual({ kind: 'phone', value: '+14155551234' });
    // Her texts never say her name, and still come back through her.
    const texts = (byPhone.sourceHits ?? []).filter((h) => h.source === 'imessage');
    expect(texts.length).toBeGreaterThan(0);
    for (const hit of texts) expect(hit.via).toEqual([{ contactId: anna.id, name: anna.displayName }]);

    // The same person, typed three other ways: one result each time, never a card row.
    for (const query of ['(415) 555-12', 'anna@acme', 'annie lop']) {
      const out = await search(page, query);
      expect(
        out.contacts.map((c) => c.id),
        query,
      ).toEqual([anna.id]);
      expect(
        (out.sourceHits ?? []).some((h) => h.source === 'apple-contacts'),
        query,
      ).toBe(false);
    }
    // A different Anna Lopez from Gmail is a Contact of her own: two results, each once.
    const byName = await search(page, 'anna lopez');
    expect(new Set(byName.contacts.map((c) => c.id)).size).toBe(byName.contacts.length);
    expect(byName.contacts.map((c) => c.id)).toContain(anna.id);
    expect(byName.contacts.length).toBe(2);

    // What the user sees: one Contacts row with what matched, labelled messages, no card rows.
    await page.evaluate((q) => {
      location.hash = `/search?q=${encodeURIComponent(q)}`;
    }, '(415) 555-1234');
    await expect(page.locator('.search-panel--full [data-testid="search-person"]')).toHaveCount(1);
    await expect(page.getByTestId('search-contact-match')).toHaveText('phone +14155551234');
    await expect(
      page.locator('.search-panel--full .search-row[data-source="imessage"] [data-testid="search-via"]').first(),
    ).toContainText(anna.displayName);
    await expect(page.locator('.search-panel--full .search-row[data-source="apple-contacts"]')).toHaveCount(0);

    // "Not the same person" on her number: the next search follows the split.
    const split = await page.evaluate(
      ([id, identity]) => window.brief.splitContactIdentity(id as string, identity as { kind: 'phone'; value: string }),
      [anna.id, { kind: 'phone', value: '+14155551234' }] as const,
    );
    // Saved at once; the regrouping runs in the backfill worker (refactoring-roadmap-2026-10 D8).
    expect(split).toEqual({ pending: true });
    await expect
      .poll(async () => (await search(page, '(415) 555-1234')).contacts.map((c) => c.id))
      .not.toEqual([anna.id]);
    const after = await search(page, '(415) 555-1234');
    const taken = after.contacts[0]!.id;
    expect(after.contacts.map((c) => c.id)).toEqual([taken]);
    for (const hit of (after.sourceHits ?? []).filter((h) => h.source === 'imessage'))
      expect(hit.via?.map((v) => v.contactId)).toEqual([taken]);
    expect((await search(page, 'anna@acme')).contacts.map((c) => c.id)).toEqual([anna.id]);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
