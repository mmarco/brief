/** Complete upstream viewer smoke in an owned isolated Electron session. */
import { _electron as electron } from 'playwright';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
const viewerRoot = process.argv[2];
if (!viewerRoot) throw new Error('Usage: node scripts/probe-reader-pdf-viewer.mjs <unpacked-generic-viewer>');
const dir = await mkdtemp(join(tmpdir(), 'brief-pdf-viewer-probe-'));
let application;
try {
  const documentPath = join(dir, 'document.pdf');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = 'BT /F1 16 Tf 30 230 Td (Owned PDF viewer probe) Tj ET';
  objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  let pdf = '%PDF-1.7\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => String(n).padStart(10, '0') + ' 00000 n ')
    .join('\n')}\ntrailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF\n`;
  await writeFile(documentPath, pdf);
  const encryptedPath = join(dir, 'encrypted.pdf');
  const protectedPdf = new PDFDocument({
    userPassword: 'fixture-password',
    ownerPassword: 'fixture-owner',
    compress: false,
  });
  const protectedStream = createWriteStream(encryptedPath);
  protectedPdf.pipe(protectedStream);
  protectedPdf.text('Owned password PDF viewer probe');
  protectedPdf.addPage().text('Owned second page');
  protectedPdf.end();
  await finished(protectedStream);
  const corruptPath = join(dir, 'corrupt.pdf');
  await writeFile(corruptPath, '%PDF-1.7\nOwned intentionally incomplete fixture\n');
  const entry = join(dir, 'main.cjs');
  const host = resolve('resources/pdfjs-host'),
    root = resolve(viewerRoot);
  await writeFile(
    entry,
    `
const {app,BrowserWindow,protocol,session}=require('electron');const {readFile}=require('node:fs/promises');const {join,resolve,sep}=require('node:path');
protocol.registerSchemesAsPrivileged([{scheme:'brief-pdf-probe',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
app.whenReady().then(()=>{
 const s=session.fromPartition('brief-owned-pdf-probe');globalThis.outgoing=[];
 s.webRequest.onBeforeRequest((details,callback)=>{if(!details.url.startsWith('brief-pdf-probe:')&&!details.url.startsWith('blob:')&&!details.url.startsWith('data:')){globalThis.outgoing.push(details.url);callback({cancel:true});}else callback({cancel:false});});
 s.protocol.handle('brief-pdf-probe',async request=>{
  const u=new URL(request.url);if(u.hostname!=='viewer')return new Response(null,{status:403});
  if(u.pathname==='/document/token')return new Response(await readFile(${JSON.stringify(documentPath)}),{headers:{'Content-Type':'application/pdf'}});
  if(u.pathname==='/document/encrypted')return new Response(await readFile(${JSON.stringify(encryptedPath)}),{headers:{'Content-Type':'application/pdf'}});
  if(u.pathname==='/document/corrupt')return new Response(await readFile(${JSON.stringify(corruptPath)}),{headers:{'Content-Type':'application/pdf'}});
  const hostFile=u.pathname==='/web/brief-host.js'||u.pathname==='/web/brief-host.css';
  const path=resolve(hostFile?${JSON.stringify(host)}:${JSON.stringify(root)},hostFile?u.pathname.split('/').pop():'.'+u.pathname);
  if(!path.startsWith((hostFile?${JSON.stringify(host)}:${JSON.stringify(root)})+sep))return new Response(null,{status:403});
  try {let body=await readFile(path);if(u.pathname==='/web/viewer.html')body=Buffer.from(body.toString().replace('connect-src * blob: data:','connect-src \\'self\\' blob: data:').replace('<script src="viewer.mjs"','<script src="brief-host.js"></script><link rel="stylesheet" href="brief-host.css"><script src="viewer.mjs"'));
  const type=path.endsWith('.html')?'text/html':path.endsWith('.mjs')||path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.wasm')?'application/wasm':'application/octet-stream';return new Response(body,{headers:{'Content-Type':type}});
  }catch{return new Response(null,{status:404});}
 });
 const w=new BrowserWindow({show:false,webPreferences:{session:s,sandbox:true,contextIsolation:true,nodeIntegration:false}});w.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 w.loadURL('brief-pdf-probe://viewer/web/viewer.html?file='+encodeURIComponent('brief-pdf-probe://viewer/document/token'));
});
`,
  );
  application = await electron.launch({ args: [entry, `--user-data-dir=${join(dir, 'profile')}`] });
  const page = await application.firstWindow();
  page.on('console', (message) => {
    if (message.type() === 'error') process.stderr.write(message.text() + '\n');
  });
  await page.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 1, null, { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('.page canvas')?.width > 0, null, { timeout: 30000 });
  const result = await page.evaluate(() => ({
    pages: window.PDFViewerApplication.pdfDocument.numPages,
    scripting: window.PDFViewerApplicationOptions.get('enableScripting'),
    editor: window.PDFViewerApplicationOptions.get('annotationEditorMode'),
    xfa: window.PDFViewerApplicationOptions.get('enableXfa'),
    node: typeof window.require,
    brief: typeof window.brief,
  }));
  assert.deepEqual(result, {
    pages: 1,
    scripting: false,
    editor: -1,
    xfa: false,
    node: 'undefined',
    brief: 'undefined',
  });
  await page.locator('#viewFindButton').click();
  await page.locator('#findInput').fill('Owned');
  await page.waitForFunction(() => document.querySelectorAll('.highlight').length > 0, null, { timeout: 10000 });
  await page.locator('#zoomInButton').click();
  assert.deepEqual(await application.evaluate(() => globalThis.outgoing), []);
  await page.goto(
    'brief-pdf-probe://viewer/web/viewer.html?file=' +
      encodeURIComponent('brief-pdf-probe://viewer/document/encrypted'),
  );
  await page.locator('#passwordDialog[open]').waitFor();
  await page.locator('#password').fill('fixture-password');
  await page.locator('#passwordSubmit').click();
  await page.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2, null, { timeout: 30000 });
  await page.locator('#next').click();
  await page.waitForFunction(() => window.PDFViewerApplication.page === 2);
  await page.addInitScript(() => {
    document.addEventListener('webviewerloaded', () => {
      window.PDFViewerApplication.initializedPromise.then(() =>
        window.PDFViewerApplication.eventBus.on('documenterror', (event) => {
          window.probeDocumentError = event.message;
        }),
      );
    });
  });
  let nativeError = null;
  page.once('dialog', async (dialog) => {
    nativeError = { type: dialog.type(), message: dialog.message() };
    await dialog.accept();
  });
  await page.goto(
    'brief-pdf-probe://viewer/web/viewer.html?file=' + encodeURIComponent('brief-pdf-probe://viewer/document/corrupt'),
  );
  await page.waitForFunction(() => typeof window.probeDocumentError === 'string', null, { timeout: 30000 });
  const error = await page.evaluate(() => ({
    message: window.probeDocumentError,
    visibleBody: document.body.innerText.includes(window.probeDocumentError),
    visibleDialog: !!document.querySelector('dialog[open]'),
  }));
  assert.equal(error.visibleBody, false);
  assert.equal(error.visibleDialog, false);
  assert.deepEqual(nativeError, { type: 'alert', message: error.message });
  assert.deepEqual(await application.evaluate(() => globalThis.outgoing), []);
  process.stdout.write(
    JSON.stringify({
      result,
      search: 'matched',
      zoom: 'supplied control',
      password: 'supplied dialog',
      navigation: 'second page',
      error,
      nativeError,
      outgoing: 0,
    }) + '\n',
  );
} finally {
  await application?.close();
  await rm(dir, { recursive: true, force: true });
}
