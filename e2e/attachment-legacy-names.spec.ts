import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { cpSync, rmSync, readFileSync, renameSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
test('legacy retained copies: local refusal, repeat Reveal, header recognition and interrupted naming survive restart', async () => {
  test.setTimeout(120000);
  const profile = createTestProfile();
  const dir = profile.profileDir,
    originals = join(dir, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  const original = join(originals, 'aa/01/FX-ATT-1/photo.jpg'),
    before = readFileSync(original);
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(dir, { imessage: true, attachmentsRoot: originals });
  let app: Pick<ElectronApplication, 'firstWindow' | 'close' | 'evaluate'> | undefined;
  const launch = () =>
    process.platform === 'win32'
      ? launchServices(dir, {
          BRIEF_IMESSAGE_FIXTURE: '1',
          IMSG_STUB_ATTACHMENTS_ROOT: originals,
          BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        })
      : electron.launch({
          args: ['.', `--user-data-dir=${dir}`],
          timeout: 30000,
          env: {
            ...process.env,
            BRIEF_IMESSAGE_FIXTURE: '1',
            IMSG_STUB_ATTACHMENTS_ROOT: originals,
            BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
          },
        });
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    if (process.platform === 'win32')
      await expect(page.evaluate(() => window.brief.connectConnector('imessage'))).rejects.toThrow(
        'source-platform-unsupported',
      );
    else await page.evaluate(() => window.brief.connectConnector('imessage'));
    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await window.brief.inspectionSummaries()).find((s) => s.source === 'imessage')?.storedAttachments,
          ),
        { timeout: 30000 },
      )
      .toBe(2);
    await page.evaluate(() => window.brief.disconnectConnector('imessage', { retention: 'keep' }));
    await app.close();
    app = undefined;
    const db = new Database(join(dir, 'brief.db'));
    let files: Array<{ id: string; account_id: string; relative_path: string; digest: string }>;
    try {
      files = db
        .prepare(
          "SELECT attachment_id id,account_id,relative_path,digest FROM imessage_attachment_copies WHERE state='copied' ORDER BY attachment_id",
        )
        .all() as typeof files;
      for (const f of files) {
        const legacy = f.account_id + '/' + f.id + '-legacy';
        renameSync(join(dir, 'source-files/imessage', f.relative_path), join(dir, 'source-files/imessage', legacy));
        db.prepare('UPDATE imessage_attachment_copies SET relative_path=? WHERE attachment_id=?').run(legacy, f.id);
        f.relative_path = legacy;
      }
      db.exec('DELETE FROM source_file_names; DELETE FROM source_file_relocations;');
      const png = Buffer.alloc(64);
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
      png.writeUInt32BE(13, 8);
      png.write('IHDR', 12);
      png.writeUInt32BE(180, 16);
      png.writeUInt32BE(180, 20);
      const f = files[1]!;
      writeFileSync(join(dir, 'source-files/imessage', f.relative_path), png);
      f.digest = createHash('sha256').update(png).digest('hex');
      db.prepare(
        "UPDATE imessage_attachments SET filename='legacy.pluginPayloadAttachment',transfer_name='legacy.pluginPayloadAttachment',mime_type=NULL,uti=NULL WHERE id=?",
      ).run(f.id);
      db.prepare('UPDATE imessage_attachment_copies SET byte_count=?,digest=? WHERE attachment_id=?').run(
        png.length,
        f.digest,
        f.id,
      );
    } finally {
      db.close();
    }
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await captureFinder(app);
    const a = files[0]!,
      b = files[1]!,
      root = join(dir, 'source-files/imessage', a.account_id);
    symlinkSync(dir, join(root, 'photo.jpg'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), a.id)).rejects.toThrow(
      'unsafe-file-symlink',
    );
    expect(existsSync(join(dir, 'source-files/imessage', a.relative_path))).toBe(true);
    rmSync(join(root, 'photo.jpg'));
    await page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), a.id);
    expect(basename((await finderPaths(app)).at(-1)!)).toBe('photo.jpg');
    await page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), a.id);
    expect(await finderPaths(app)).toHaveLength(2);
    // A test-only failure immediately after the filesystem link leaves durable intent.
    await app.evaluate(async () => {
      const fs = process.getBuiltinModule('fs').promises;
      const originalLink = fs.link;
      const sync = process.getBuiltinModule('module').syncBuiltinESMExports;
      fs.link = async (from, to) => {
        await originalLink(from, to);
        fs.link = originalLink;
        sync();
        throw Error('interrupted-local-naming');
      };
      sync();
    });
    await expect(page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), b.id)).rejects.toThrow(
      'interrupted-local-naming',
    );
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await captureFinder(app);
    await page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), b.id);
    const named = (await finderPaths(app)).at(-1)!;
    expect(basename(named)).toBe('legacy.png');
    expect(createHash('sha256').update(readFileSync(named)).digest('hex')).toBe(b.digest);
    expect(readFileSync(original)).toEqual(before);
    // Repeat with a paused link while deleting the retained account.
    await app.close();
    app = undefined;
    const writable = new Database(join(dir, 'brief.db'));
    const legacy = b.account_id + '/' + b.id + '-race';
    try {
      renameSync(named, join(dir, 'source-files/imessage', legacy));
      writable.prepare('UPDATE imessage_attachment_copies SET relative_path=? WHERE attachment_id=?').run(legacy, b.id);
      writable.prepare('DELETE FROM source_file_names WHERE attachment_id=?').run(b.id);
    } finally {
      writable.close();
    }
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await app.evaluate(() => {
      const fs = process.getBuiltinModule('fs').promises,
        originalLink = fs.link,
        sync = process.getBuiltinModule('module').syncBuiltinESMExports;
      fs.link = async (from, to) => {
        await originalLink(from, to);
        fs.link = originalLink;
        sync();
        await new Promise<void>((resolve) => {
          (globalThis as typeof globalThis & { releaseNaming: () => void }).releaseNaming = resolve;
        });
      };
      sync();
    });
    const revealing = page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), b.id);
    const refused = expect(revealing).rejects.toThrow('stale-file-relocation');
    await expect
      .poll(() =>
        app!.evaluate(() => typeof (globalThis as typeof globalThis & { releaseNaming?: () => void }).releaseNaming),
      )
      .toBe('function');
    const deleting = page.evaluate(() => window.brief.deleteSourceData('imessage'));
    await expect
      .poll(() => {
        const db = new Database(join(dir, 'brief.db'), { readonly: true });
        try {
          return (db.prepare("SELECT count(*) n FROM source_connections WHERE phase='deleting'").get() as { n: number })
            .n;
        } finally {
          db.close();
        }
      })
      .toBeGreaterThan(0);
    await app.evaluate(() => (globalThis as typeof globalThis & { releaseNaming: () => void }).releaseNaming());
    await refused;
    await deleting;
    expect(existsSync(join(dir, 'source-files/imessage', legacy))).toBe(false);
    expect(existsSync(named)).toBe(false);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
