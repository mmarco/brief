/** Native-mode smoke through npm run dev; owned corpus/profile, no connector mocks. */
import { chromium } from 'playwright';
import { build } from 'esbuild';
import Database from 'better-sqlite3';
import { mkdtemp, readFile, writeFile, mkdir, rm, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const bundle = join(homedir(), 'Library/Application Support/Brief-Dev/Brief-Dev.app'),
  plist = join(bundle, 'Contents/Info.plist');
const plistValue = (key) =>
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, plist], { encoding: 'utf8' }).trim();
assert.equal(plistValue('CFBundleIdentifier'), 'dev.briefapp.local');
assert.equal(plistValue('CFBundleVersion'), '44.3.0');
for (const key of [
  'NSContactsUsageDescription',
  'NSAppleEventsUsageDescription',
  'NSCalendarsUsageDescription',
  'NSCalendarsFullAccessUsageDescription',
])
  assert.ok(plistValue(key));
for (const helper of ['imsg', 'gog']) assert.ok(existsSync(join(bundle, 'Contents/Resources', helper, helper)));
const immutable = [
  plist,
  join(bundle, 'Contents/MacOS/Brief-Dev'),
  join(bundle, 'Contents/_CodeSignature/CodeResources'),
];
const signature = async () =>
  Promise.all(
    immutable.map(async (path) =>
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    ),
  );
const before = await signature(),
  directory = await mkdtemp(join(tmpdir(), 'brief-reader-native-dev-')),
  profile = join(directory, 'profile');
await mkdir(profile);
const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const inspector = server.address().port;
await new Promise((resolve) => server.close(resolve));
const require = createRequire(resolve('package.json'));
let browser,
  child,
  session,
  browserPid,
  closed = false,
  childExited = false,
  log = '';
const waitFor = async (test, timeout = 45000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error('Owned dev smoke timed out');
};
const evaluate = async (fn, arg) => {
  const targets = await fetch(`http://127.0.0.1:${inspector}/json/list`).then((r) => r.json()),
    socket = new WebSocket(targets[0].webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(Error('Owned inspector unavailable')), { once: true });
    });
    const expression = `Promise.resolve((${fn.toString()})(process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'),${JSON.stringify(arg) ?? 'undefined'}))`;
    return await new Promise((resolve, reject) => {
      socket.addEventListener('message', (event) => {
        const response = JSON.parse(String(event.data));
        if (response.id !== 1) return;
        if (response.error || response.result?.exceptionDetails)
          reject(Error(response.result?.exceptionDetails?.exception?.description ?? 'Owned evaluation failed'));
        else resolve(response.result.result.value);
      });
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });
  } finally {
    socket.close();
  }
};
try {
  const env = {
    ...process.env,
    BRIEF_DEV_APP_DIR: dirname(bundle),
    ANTHROPIC_API_KEY: '',
    BRIEF_LLMAPI_QA: '0',
    BRIEF_NOTESTORE_PATH: join(directory, 'absent-notes'),
    BRIEF_CHATDB_PATH: join(directory, 'absent-messages'),
    BRIEF_APPLE_MAIL_INDEX_PATH: join(directory, 'absent-mail'),
    ELECTRON_CLI_ARGS: JSON.stringify([
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      `--inspect=127.0.0.1:${inspector}`,
    ]),
  };
  for (const key of Object.keys(env)) if (/^BRIEF_.*_FIXTURE$/.test(key)) delete env[key];
  child = spawn(
    'npm',
    [
      'run',
      'dev',
      '--',
      '--',
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      `--inspect=127.0.0.1:${inspector}`,
    ],
    { cwd: resolve('.'), env, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      log = (log + chunk).slice(-60000);
    });
  child.on('exit', () => {
    childExited = true;
  });
  const portFile = join(profile, 'DevToolsActivePort');
  await waitFor(() => {
    if (childExited) throw Error('npm run dev exited: ' + log.slice(-2000));
    return existsSync(portFile);
  });
  assert.ok(log.includes('already configured'));
  assert.ok(!log.includes('Cloning '));
  const port = Number((await readFile(portFile, 'utf8')).split('\n')[0]);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  session = await browser.newBrowserCDPSession();
  browserPid = (await session.send('SystemInfo.getProcessInfo')).processInfo.find((p) => p.type === 'browser').id;
  const actual = await evaluate(({ app }) => ({
    profile: app.getPath('userData'),
    executable: process.execPath,
    arch: process.arch,
    electron: process.versions.electron,
    fixtures: Object.keys(process.env).filter((key) => /^BRIEF_.*_FIXTURE$/.test(key) && process.env[key]),
    resources: app.getAppPath(),
  }));
  assert.equal(await realpath(actual.profile), await realpath(profile));
  assert.ok(actual.executable.startsWith(bundle + '/'));
  assert.deepEqual(actual.fixtures, []);
  let page;
  await waitFor(() => {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /^http:\/\/(localhost|127\.0\.0\.1):/.test(p.url()));
    return !!page;
  });
  await page.waitForFunction(() => !!window.brief);
  await evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (/^http:\/\/(localhost|127\.0\.0\.1):/.test(window.webContents.getURL())) window.webContents.closeDevTools();
  });
  // Reuse the existing TEST-ONLY source corpus writer, directly against this
  // fresh owned profile. No connector is enabled and no provider is contacted.
  const seedModule = join(directory, 'seed.mjs');
  await build({
    stdin: {
      contents: `export {seedRecord} from ${JSON.stringify(resolve('src/db/rag/testing.ts'))};`,
      resolveDir: resolve('.'),
    },
    outfile: seedModule,
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['electron'],
    banner: { js: `const __dirname=${JSON.stringify(resolve('src/db/rag'))};` },
    logLevel: 'silent',
    plugins: [
      {
        name: 'owned-native-modules',
        setup(build) {
          build.onResolve({ filter: /^(better-sqlite3|sqlite-vec)$/ }, (args) => ({
            path: require.resolve(args.path),
            external: true,
          }));
        },
      },
    ],
  });
  const { seedRecord } = await import(pathToFileURL(seedModule).href),
    db = new Database(join(profile, 'brief.db')),
    records = [];
  try {
    for (const [name, mime] of [
      ['photo.heic', 'image/heic'],
      ['pages.tiff', 'image/tiff'],
      ['static.svg', 'image/svg+xml'],
      ['clip.avi', 'video/x-msvideo'],
      ['tone.flac', 'audio/flac'],
      ['document.pdf', 'application/pdf'],
    ]) {
      const bytes = await readFile(resolve('src/connectors/testing/media/formats', name));
      const record = seedRecord(db, 'gmail', 'owned-' + name, {
        accountKey: 'owned-media-smoke',
        edit: (p) => {
          p.title = 'Owned ' + name;
          p.body = 'Owned native-mode media smoke';
          p.timestamp = Date.now();
          p.attachments = [
            {
              partKey: 'media',
              attachmentId: 'owned',
              filename: name,
              mimeType: mime,
              disposition: 'attachment',
              contentId: null,
              size: bytes.length,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
        },
      });
      const attachment = db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').get(record.id).id,
        relative = record.account_id + '/' + attachment;
      await mkdir(join(profile, 'source-files/gmail', record.account_id), { recursive: true });
      await writeFile(join(profile, 'source-files/gmail', relative), bytes);
      db.prepare(
        "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=?,digest=? WHERE attachment_id=?",
      ).run(relative, bytes.length, createHash('sha256').update(bytes).digest('hex'), attachment);
      records.push({ id: record.id, name });
    }
    assert.equal(db.prepare('SELECT count(*) n FROM source_connections WHERE enabled=1').get().n, 0);
  } finally {
    db.close();
  }
  const outgoing = [];
  browser.contexts()[0].on('page', (p) =>
    p.on('request', (r) => {
      if (
        /^https?:/.test(r.url()) &&
        !r.url().startsWith('http://localhost:') &&
        !r.url().startsWith('http://127.0.0.1:')
      )
        outgoing.push(r.url());
    }),
  );
  const results = [];
  for (const record of records) {
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, record.id);
    await page.getByTestId('content-media').waitFor();
    if (record.name.endsWith('.pdf')) {
      const opened = browser.contexts()[0].waitForEvent('page');
      await page.getByRole('button', { name: 'View PDF: ' + record.name }).click();
      const pdf = await opened;
      await pdf.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2);
      assert.deepEqual(await pdf.evaluate(() => ({ brief: typeof window.brief, node: typeof window.require })), {
        brief: 'undefined',
        node: 'undefined',
      });
      await pdf.screenshot({ path: join(directory, 'local-pdf.png') });
    } else if (record.name.endsWith('.flac')) {
      const audio = page.locator('.yarl__slide_current audio');
      await waitFor(() => audio.evaluate((a) => a.readyState >= 1));
      await page.locator('.plyr__controls [data-plyr=play]').click();
      await waitFor(() => audio.evaluate((a) => a.currentTime > 0));
      await page.screenshot({ path: join(directory, 'local-audio.png') });
    } else if (record.name.endsWith('.avi')) {
      const video = page.locator('.yarl__slide_current video');
      await video.waitFor();
      await waitFor(() => video.evaluate((v) => v.readyState >= 1));
      await video.evaluate((v) => v.play());
      await waitFor(() => video.evaluate((v) => v.currentTime > 0));
    } else await waitFor(() => page.locator('.yarl__slide_current img').evaluate((i) => i.naturalWidth === 128));
    results.push(record.name);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await page.getByTestId('content-list').waitFor();
  }
  assert.deepEqual(outgoing, []);
  await session.send('Browser.close').catch(() => {});
  await waitFor(() => childExited, 10000).catch(() => {});
  closed = true;
  assert.deepEqual(await signature(), before);
  await writeFile(join(directory, 'dev.log'), log);
  console.log(
    JSON.stringify({ actual, formats: results, outgoing, sharedBundleUnchanged: true, evidence: directory }, null, 2),
  );
} catch (error) {
  for (const page of browser?.contexts().flatMap((c) => c.pages()) ?? []) {
    try {
      console.error('Owned renderer:', page.url(), (await page.locator('body').innerText()).slice(-1800));
      await page.screenshot({ path: join(directory, 'failure.png') });
    } catch {
      /* A closed owned page has no evidence. */
    }
  }
  await writeFile(join(directory, 'dev.log'), log);
  console.error('Owned dev evidence:', directory, '\n' + log.slice(-6000));
  throw error;
} finally {
  if (!closed && session) await session.send('Browser.close').catch(() => {});
  if (!closed && browserPid)
    try {
      process.kill(browserPid, 'SIGTERM');
    } catch {
      /* Owned process already exited. */
    }
  await browser?.close().catch(() => {});
  if (child && !childExited)
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* Owned npm process group already exited. */
    }
  // Keep small screenshots/logs as review evidence; remove only this owned
  // profile after its Electron browser has exited.
  if (browserPid)
    await waitFor(() => {
      try {
        process.kill(browserPid, 0);
        return false;
      } catch (e) {
        return e.code === 'ESRCH';
      }
    }, 10000);
  await rm(profile, { recursive: true, force: true });
}
