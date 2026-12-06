/** Owned, synthetic Electron/Node-worker smoke; never opens a Brief profile. */
import { _electron as electron } from 'playwright';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const heicPath = process.argv[2];
if (!heicPath) throw new Error('Usage: node scripts/probe-reader-media-libraries.mjs <synthetic.heic>');
const dir = await mkdtemp(join(tmpdir(), 'brief-media-library-probe-'));
let application;
try {
  const root = resolve(process.argv[3] ?? '.');
  const worker = join(dir, 'worker.cjs'),
    entry = join(dir, 'main.cjs');
  await writeFile(
    worker,
    `
const {parentPort,workerData}=require('node:worker_threads');
const {createRequire}=require('node:module');
const {readFile}=require('node:fs/promises');
const load=createRequire(workerData.root+'/package.json');
(async()=>{
 const sharp=load('sharp'),{Resvg}=load('@resvg/resvg-js');
 parentPort.postMessage({stage:'native-loaded'});
 const h=load('libheif-js/wasm-bundle');await h.ready;
 parentPort.postMessage({stage:'heif-loaded'});
 const original=await readFile(workerData.heicPath);
 const frames=await load('heic-decode').all({buffer:original});
 const dimensions=frames.map(i=>({width:i.width,height:i.height}));frames.dispose();
 const converted=await load('heic-convert')({buffer:original,format:'PNG'});
 const png=await sharp(converted).metadata();
 const tiff=await sharp(converted).tiff().toBuffer();
 const scan=await sharp(tiff).png().toBuffer();
 const svg=new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="9"><rect width="12" height="9" fill="red"/></svg>',{font:{loadSystemFonts:false}}).render().asPng();
 const {fileTypeFromBuffer}=await import(load.resolve('file-type'));
 const {XMLParser}=load('fast-xml-parser');
 const xml=new XMLParser({processEntities:false,ignoreAttributes:false}).parse('<svg xmlns="http://www.w3.org/2000/svg"/>');
 const valid=load('fast-xml-validator').SyntaxValidator.validate('<svg xmlns="http://www.w3.org/2000/svg"/>');
 parentPort.postMessage({electron:process.versions.electron,node:process.versions.node,arch:process.arch,
 engine:h.heif_get_version(),dimensions,png:{width:png.width,height:png.height},
 tiff:(await sharp(scan).metadata()).format,svg:(await sharp(svg).metadata()).width,
 recognized:(await fileTypeFromBuffer(converted)).mime,xml:xml.svg['@_xmlns'],valid,native:sharp.versions});
})().catch(e=>{throw e;});
`,
  );
  await writeFile(
    entry,
    `
const {app,BrowserWindow}=require('electron');const {Worker}=require('node:worker_threads');
app.whenReady().then(()=>{
 globalThis.mediaProbe=new Promise((resolve,reject)=>{const worker=new Worker(${JSON.stringify(worker)},{workerData:${JSON.stringify({ root, heicPath: resolve(heicPath) })}});const timeout=setTimeout(()=>{worker.terminate();reject(new Error('Library worker deadline exceeded'));},30000);worker.on('message',result=>{if(result.stage){console.log(result.stage);return;}clearTimeout(timeout);resolve(result);});worker.once('error',error=>{clearTimeout(timeout);reject(error);});});
 const window=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
 window.loadURL('data:text/html,<title>Owned library probe</title>');
});
`,
  );
  application = await electron.launch({
    ...(process.argv[4] ? { executablePath: resolve(process.argv[4]) } : {}),
    args: [entry, `--user-data-dir=${join(dir, 'profile')}`],
  });
  application.process().stdout?.on('data', (chunk) => process.stdout.write(chunk));
  const result = await application.evaluate(() => globalThis.mediaProbe);
  assert.equal(result.electron, '44.3.0');
  assert.equal(result.engine, '1.23.2');
  assert.ok(result.dimensions.length > 0);
  assert.ok(result.png.width > 0);
  assert.equal(result.tiff, 'png');
  assert.equal(result.svg, 12);
  assert.equal(result.recognized, 'image/png');
  assert.equal(result.xml, 'http://www.w3.org/2000/svg');
  assert.equal(result.valid, true);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} finally {
  await application?.close();
  await rm(dir, { recursive: true, force: true });
}
