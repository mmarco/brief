import { expect, test, chromium } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestProfile, holdTestProfile } from './helpers/profileOwnership';
import { spawnOwned } from '../src/shared/node/ownedProcess';
const DRIVER =
  "'use strict';\nconst fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');\n(async()=>{\n const root=process.argv[2],asar=path.join(root,'resources/app.asar');\n const requireApp=require('node:module').createRequire(path.join(asar,'package.json'));\n assert.equal(process.platform,'win32');assert.equal(process.arch,'arm64');\n const Database=requireApp('better-sqlite3'),db=new Database(':memory:');\n db.loadExtension(requireApp.resolve('brief-sqlite-vec-win32-arm64/vec0.dll').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep));\n assert.equal(db.prepare('select vec_version() as v').get().v,'v0.1.9');\n db.exec('create virtual table v using vec0(embedding float[2])');db.prepare('insert into v(rowid,embedding) values(1,?)').run(Buffer.from(new Float32Array([1,2]).buffer));\n assert.equal(db.prepare('select rowid from v where embedding match ? and k=1').get(Buffer.from(new Float32Array([1,2]).buffer)).rowid,1);db.close();\n const facts=requireApp('brief-windows-file-facts').inspectPath(process.execPath);assert.ok(facts);\n const sharp=requireApp('sharp');const png=await sharp({create:{width:2,height:2,channels:4,background:'#123456'}}).png().toBuffer();assert.ok(png.length>20);\n const {Resvg}=requireApp('@resvg/resvg-js');assert.ok(new Resvg('<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"2\" height=\"2\"><rect width=\"2\" height=\"2\"/></svg>').render().asPng().length>20);\n const childEnv={...process.env};delete childEnv.ELECTRON_RUN_AS_NODE;\n const host=cp.spawnSync(requireApp.resolve('brief-windows-process-host/host.exe').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep),['--sample-memory',String(process.pid)],{env:childEnv,encoding:'utf8',timeout:10000,windowsHide:true});assert.equal(host.status,0,host.stderr);assert.match(host.stdout.trim(),/^[1-9]\\d*$/);\n for(const name of ['gog','wacli','slacrawl']){\n  const version=cp.spawnSync(path.join(root,'resources',name,name+'.exe'),['--version'],{env:childEnv,encoding:'utf8',timeout:15000,windowsHide:true});assert.equal(version.status,0,name+': '+version.stderr);assert.ok((version.stdout+version.stderr).trim());\n }\n for(const name of ['ffmpeg','ffprobe']){\n  const v=cp.spawnSync(path.join(root,'resources/reader-media/ffmpeg/arm64',name+'.exe'),['-version'],{env:childEnv,encoding:'utf8',timeout:15000,windowsHide:true});assert.equal(v.status,0,v.stderr);assert.match(v.stdout,/9\\.0\\.2/);\n }\n console.log(JSON.stringify({target:'win32-arm64',native:['sqlite','sqlite-vec-real-query','file-facts','sharp','resvg','process-host'],helpers:3,converters:2,path:process.env.PATH}));\n})().catch(e=>{console.error(e.stack);process.exitCode=1});\n";

test('Windows ARM64 packaged native payload and app work without developer PATH', async () => {
  test.skip(process.platform !== 'win32' || process.arch !== 'arm64', 'Native Windows ARM64 package acceptance');
  test.setTimeout(120000);
  const folder = resolve(process.env.BRIEF_PACKAGED_TEST_DIR ?? 'release/windows-arm64/win-arm64-unpacked');
  const exe = join(folder, 'Brief.exe');
  expect(existsSync(exe), 'Run npm run package:win:arm64:dir').toBe(true);
  const profile = createTestProfile();
  const home = join(profile.root, 'home Ω &');
  mkdirSync(home);
  const env: Record<string, string> = {
    SystemRoot: process.env.SystemRoot!,
    WINDIR: process.env.SystemRoot!,
    PATH: join(process.env.SystemRoot!, 'System32'),
    TEMP: profile.root,
    TMP: profile.root,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'),
    LOCALAPPDATA: join(home, 'AppData/Local'),
  };
  const script = join(home, 'native-probe.cjs');
  writeFileSync(script, DRIVER);
  let release: (() => void) | undefined;
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  let child: ReturnType<typeof spawnOwned> | undefined;
  let stopped: Promise<void> | undefined;
  let exitCode: number | null | undefined;
  try {
    const native = spawnSync(exe, [script, folder], {
      cwd: folder,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 90000,
      windowsHide: true,
    });
    expect(native.status, native.stderr).toBe(0);
    const report = JSON.parse(native.stdout.trim());
    expect(report.target).toBe('win32-arm64');
    expect(report.native).toContain('sqlite-vec-real-query');
    expect(report.path).toBe(env.PATH);
    release = holdTestProfile(profile.profileDir);
    child = spawnOwned(exe, ['--user-data-dir=' + profile.profileDir, '--remote-debugging-port=0'], {
      cwd: folder,
      env,
      windowsHide: true,
      stdio: 'ignore',
    });
    stopped = new Promise<void>((done) =>
      child!.once('close', (code) => {
        exitCode = code;
        done();
      }),
    );
    const portFile = join(profile.profileDir, 'DevToolsActivePort');
    await expect.poll(() => existsSync(portFile), { timeout: 30000 }).toBe(true);
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
    expect(port).toBeGreaterThan(0);
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
    const page = browser.contexts()[0]!.pages()[0]!;
    await page.waitForFunction(() => !!window.brief);
    expect(existsSync(join(profile.profileDir, 'brief.db')), 'Packaged main must use the owned profile').toBe(true);
    expect(await page.evaluate(() => window.brief.getContact('owned-empty-profile'))).toBeNull();
    expect(await page.evaluate(() => window.brief.backgroundReads.getContact('owned-empty-profile'))).toBeNull();
    expect(await page.evaluate(() => window.brief.platform)).toBe('win32');
    const session = await browser.newBrowserCDPSession();
    await session.send('Browser.close').catch((error: Error) => {
      if (!error.message.includes('Target page, context or browser has been closed')) throw error;
    });
    await Promise.race([
      stopped,
      new Promise<never>((_, reject) => setTimeout(() => reject(Error('Packaged app did not close')), 10000)),
    ]);
    expect(exitCode).toBe(0);
  } finally {
    await browser?.close().catch(() => {});
    if (child && stopped) {
      child.kill('SIGTERM');
      await Promise.race([
        stopped,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(Error('Owned packaged process not settled; profile preserved')), 15000),
        ),
      ]);
    }
    release?.();
    profile.cleanup();
  }
});
