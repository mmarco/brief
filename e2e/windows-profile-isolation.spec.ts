import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';
test.skip(process.platform !== 'win32', 'Real Windows profile and process ownership acceptance');
test('two native Windows apps use distinct owned profiles and close independently', async () => {
  const first = createTestProfile(),
    second = createTestProfile();
  const apps: Awaited<ReturnType<typeof launchBriefForTest>>[] = [];
  try {
    apps.push(
      ...(await Promise.all(
        [first, second].map((owned) => launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {} })),
      )),
    );
    expect(await apps[0]!.evaluate(({ app }) => app.getPath('userData'))).toBe(first.profileDir);
    expect(await apps[1]!.evaluate(({ app }) => app.getPath('userData'))).toBe(second.profileDir);
    expect(await apps[0]!.evaluate(() => process.pid)).not.toBe(await apps[1]!.evaluate(() => process.pid));
    await expect((await apps[0]!.firstWindow()).locator('#root')).not.toBeEmpty();
    expect(() => first.cleanup()).toThrow(/active/);
    await apps[0]!.close();
    expect(await apps[1]!.evaluate(({ app }) => app.getPath('userData'))).toBe(second.profileDir);
    first.cleanup();
  } finally {
    for (const app of apps.reverse()) await app.close();
    first.cleanup();
    second.cleanup();
  }
});

test('cancellation settles the owned native app before profile cleanup', async () => {
  const owned = createTestProfile(),
    abort = new AbortController();
  const app = await launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {}, signal: abort.signal });
  try {
    await app.firstWindow();
    abort.abort();
    await app.close();
    owned.cleanup();
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('a too-new owned profile is refused without changing its database', async () => {
  const owned = createTestProfile(),
    abort = new AbortController();
  const Database = createRequire(import.meta.url)('better-sqlite3');
  const file = join(owned.profileDir, 'brief.db'),
    db = new Database(file);
  db.exec(
    "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER); INSERT INTO schema_migrations VALUES(999999, 'future', 0)",
  );
  db.close();
  const digest = (): string => createHash('sha256').update(readFileSync(file)).digest('hex');
  const before = digest();
  let app: Awaited<ReturnType<typeof launchBriefForTest>> | null = null;
  const opening = launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {}, signal: abort.signal }).then(
    (value) => {
      app = value;
    },
    () => {},
  );
  try {
    await expect
      .poll(
        () =>
          readdirSync(owned.root, { recursive: true })
            .filter((name) => String(name).endsWith('main.log'))
            .some((name) => readFileSync(join(owned.root, String(name)), 'utf8').includes('ProfileTooNewError')),
        { timeout: 20000 },
      )
      .toBe(true);
    abort.abort();
    await opening;
    if (app) await (app as Awaited<ReturnType<typeof launchBriefForTest>>).close();
    expect(digest()).toBe(before);
  } finally {
    abort.abort();
    await opening;
    if (app) await (app as Awaited<ReturnType<typeof launchBriefForTest>>).close();
    owned.cleanup();
  }
});
