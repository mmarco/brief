/** Pinned Electron transport evidence, using only an owned temporary test app. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, writeFileSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

test('the production CSP permits a Drive preview image in Electron', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-drive-preview-csp-'));
  const entry = join(dir, 'main.cjs'),
    html = join(dir, 'index.html');
  const source = readFileSync(resolve('src/renderer/index.html'), 'utf8');
  const policy = source.match(/<meta http-equiv="Content-Security-Policy"[^>]+>/)?.[0];
  expect(policy).toBeTruthy();
  const url = `brief-drive-preview://image/${'a'.repeat(64)}`;
  writeFileSync(html, `<!doctype html><html><head>${policy}</head><body><img src="${url}"></body></html>`);
  writeFileSync(
    entry,
    `const {app,BrowserWindow,protocol,session}=require('electron');
 protocol.registerSchemesAsPrivileged([{scheme:'brief-drive-preview',privileges:{standard:true,secure:true}}]);
 app.whenReady().then(()=>{
  session.defaultSession.protocol.handle('brief-drive-preview',()=>new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=','base64'),{headers:{'Content-Type':'image/png'}}));
  const window=new BrowserWindow({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  window.loadFile(${JSON.stringify(html)});
 });`,
  );
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [entry, `--user-data-dir=${join(dir, 'profile')}`] });
    const page = await app.firstWindow();
    await expect.poll(() => page.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('custom media requests expose the requesting top frame to webRequest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-media-protocol-'));
  const entry = join(dir, 'main.cjs');
  const html = join(dir, 'index.html');
  writeFileSync(html, '<img src="brief-media://content/authorized/image">');
  writeFileSync(
    entry,
    `const {app,BrowserWindow,protocol,session}=require('electron');
protocol.registerSchemesAsPrivileged([{scheme:'brief-media',privileges:{standard:true,secure:true,stream:true}}]);
global.mediaProbe=[];
app.whenReady().then(()=>{
 session.defaultSession.webRequest.onBeforeRequest({urls:['brief-media://*/*']},(d,cb)=>{
  global.mediaProbe.push({url:d.url,webContentsId:d.webContentsId,frameUrl:d.frame?.url,parent:d.frame?.parent===null,contents:d.webContents?.id,type:d.resourceType});cb({cancel:false});
 });
 session.defaultSession.protocol.handle('brief-media',()=>new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=','base64'),{headers:{'Content-Type':'image/png'}}));
 const w=new BrowserWindow({webPreferences:{contextIsolation:true,nodeIntegration:false}});w.loadFile(${JSON.stringify(html)});
});`,
  );
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [entry, `--user-data-dir=${join(dir, 'profile')}`] });
    const page = await app.firstWindow();
    await expect.poll(() => page.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    const requests = await app.evaluate(
      () =>
        Reflect.get(globalThis, 'mediaProbe') as Array<{
          frameUrl: string;
          parent: boolean;
          webContentsId: number;
          contents: number;
          type: string;
        }>,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ parent: true, type: 'image' });
    expect(fileURLToPath(requests[0]!.frameUrl)).toBe(html);
    expect(requests[0]?.webContentsId).toBeGreaterThan(0);
    expect(requests[0]?.contents).toBe(requests[0]?.webContentsId);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verified audio uses the production bounded range transport and refuses generic fetch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-audio-protocol-')),
    entry = join(dir, 'main.cjs'),
    html = join(dir, 'index.html'),
    file = join(dir, 'audio');
  let app: ElectronApplication | undefined;
  try {
    copyFileSync(resolve('src/connectors/testing/media/formats/tone.m4a'), file);
    await build({
      stdin: {
        contents: `export {mediaResponse,registerMediaScheme,isMediaRequestAllowed} from ${JSON.stringify(resolve('src/main/media/sourceMediaProtocol.ts'))};`,
        resolveDir: resolve('.'),
      },
      outfile: join(dir, 'transport.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      logLevel: 'silent',
    });
    const url = 'brief-media://content/' + 'a'.repeat(64) + '/' + 'b'.repeat(64);
    writeFileSync(html, `<audio controls preload="metadata" src="${url}"></audio>`);
    writeFileSync(
      entry,
      `const {app,BrowserWindow,protocol,session}=require('electron');const {open}=require('node:fs/promises');const {mediaResponse,registerMediaScheme,isMediaRequestAllowed}=require('./transport.cjs');registerMediaScheme(protocol);global.requests=[];app.whenReady().then(()=>{
   const abort=new AbortController();const media={allowed:(owner,url)=>owner.window===window.webContents.id&&url===${JSON.stringify(url)},open:async url=>{if(url!==${JSON.stringify(url)}||abort.signal.aborted)return null;const handle=await open(${JSON.stringify(file)},'r'),s=await handle.stat();return {file:handle,identity:{device:s.dev,inode:s.ino,size:s.size,mtimeMs:s.mtimeMs},mimeType:'audio/mp4',signal:abort.signal};}};
   const window=new BrowserWindow({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});global.revoke=()=>abort.abort();
   session.defaultSession.webRequest.onBeforeRequest({urls:['brief-media://*/*']},(d,cb)=>cb({cancel:!isMediaRequestAllowed(d,media,{rendererUrl:()=>${JSON.stringify('file://' + html)},isBriefWindow:c=>c.id===window.webContents.id})}));
   session.defaultSession.protocol.handle('brief-media',async request=>{const response=await mediaResponse(media,request);global.requests.push({method:request.method,range:request.headers.get('range'),status:response.status,type:response.headers.get('content-type')});return response;});window.loadFile(${JSON.stringify(html)});
  });`,
    );
    app = await electron.launch({ args: [entry, `--user-data-dir=${join(dir, 'profile')}`] });
    const page = await app.firstWindow(),
      audio = page.locator('audio');
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.readyState)).toBeGreaterThanOrEqual(1);
    await audio.evaluate(async (a: HTMLAudioElement) => {
      await a.play();
      a.currentTime = 0.5;
    });
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThanOrEqual(0.5);
    expect(
      await app.evaluate(
        () =>
          (globalThis as { requests: Array<{ method: string; range: string; status: number; type: string }> }).requests,
      ),
    ).toContainEqual({ method: 'GET', range: 'bytes=0-', status: 206, type: 'audio/mp4' });
    expect(
      await page.evaluate(async (url) => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, url),
    ).toBe(false);
    await app.evaluate(() => (globalThis as { revoke: () => void }).revoke());
    await audio.evaluate((a: HTMLAudioElement) => {
      a.pause();
      a.removeAttribute('src');
      a.load();
    });
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
