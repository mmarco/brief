/** Disposable ASAR/native-unpack smoke using production UtilityClient/worker code. */
import { _electron as electron } from 'playwright';
import { createPackageWithOptions } from '@electron/asar';
import { build } from 'esbuild';
import { mkdtemp, mkdir, cp, writeFile, rm } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const packages = process.argv[2];
if (!packages?.startsWith('/')) throw Error('Pass the owned native-package root');
const executable = process.argv[3];
const directory = await mkdtemp(join(tmpdir(), 'brief-asar-media-probe-'));
let application;
try {
  const stage = join(directory, 'stage');
  await mkdir(stage);
  await cp(join(packages, 'node_modules'), join(stage, 'node_modules'), { recursive: true });
  // Both native package sets are tested from the same unpack rule. Package
  // selection remains the library's process.arch lookup, not a custom loader.
  for (const packageName of [
    '@img/sharp-darwin-arm64',
    '@img/sharp-libvips-darwin-arm64',
    '@resvg/resvg-js-darwin-arm64',
  ]) {
    await cp(resolve('node_modules', packageName), join(stage, 'node_modules', packageName), { recursive: true });
  }
  await cp(resolve('out/main'), join(stage, 'out/main'), { recursive: true });
  await build({
    entryPoints: [resolve('src/main/workers/media-client.ts')],
    outfile: join(stage, 'out/main/owned-media-client.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['electron'],
    logLevel: 'silent',
  });
  await build({
    entryPoints: [resolve('src/main/media/media-pipeline.ts')],
    outfile: join(stage, 'out/main/owned-media-pipeline.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['electron'],
    logLevel: 'silent',
  });
  await build({
    entryPoints: [resolve('src/main/media/media-memory.ts')],
    outfile: join(stage, 'out/main/owned-media-memory.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  });
  await writeFile(
    join(directory, 'slow.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000">' +
      Array.from(
        { length: 50000 },
        (_, i) => `<rect x="${i % 4000}" y="${Math.floor(i / 4000) * 200}" width="200" height="200" fill="red"/>`,
      ).join('') +
      '</svg>',
  );
  await writeFile(
    join(stage, 'package.json'),
    JSON.stringify({ name: 'brief-owned-packaging-probe', version: '0.0.0', type: 'module', main: 'main.cjs' }),
  );
  const font = resolve('resources/reader-media/pdfjs/web/standard_fonts/LiberationSans-Regular.ttf');
  await writeFile(
    join(stage, 'main.cjs'),
    `
const {app,BrowserWindow,utilityProcess}=require('electron');const {join}=require('node:path');
app.whenReady().then(async()=>{
 const {MediaClient}=await import('./out/main/owned-media-client.mjs');
 globalThis.packagingProbe=(async()=>{const results=[];
  for(const [name,conversion,page] of [['photo.heic','heif',0],['primary-images.heif','heif',1],['pages.tiff','tiff',1],['static.svg','svg',0]]){
   const client=new MediaClient(join(app.getAppPath(),'out/main/media-worker.js'));
   try {results.push({name,...await client.run({type:'image',input:${JSON.stringify(resolve('src/connectors/testing/media/formats'))}+'/'+name,output:${JSON.stringify(directory)}+'/'+name+'.preview',conversion,page,font:${JSON.stringify(font)}},new AbortController().signal,30000)});}
   finally {await client.stop();}
  }
  const {MediaMemoryMonitor}=await import('./out/main/owned-media-memory.mjs');
  const workerPath=join(app.getAppPath(),'out/main/media-worker.js');
  const runs=[];
  {
   let pid;const client=new MediaClient(workerPath,(path,options)=>{const child=utilityProcess.fork(path,[],options);child.once('spawn',()=>{pid=child.pid;});return child;});const abort=new AbortController(),start=performance.now();
   const request=client.run({type:'image',input:${JSON.stringify(directory)}+'/slow.svg',output:${JSON.stringify(directory)}+'/early.png',conversion:'svg',page:0,font:${JSON.stringify(font)}},abort.signal,30000);abort.abort();
   try{await request;throw Error('Early cancellation unexpectedly completed');}catch(error){if(error.message!=='preview-cancelled')throw error;}finally{await client.stop();}
   let gone=false;try{if(!pid)throw Error('Missing actual spawn PID');process.kill(pid,0);}catch(error){gone=error.code==='ESRCH';}if(!gone)throw Error('Early utility cancellation was not reaped');runs.push({mode:'before-spawn',elapsedMs:Math.round(performance.now()-start),pidGone:gone});
  }
  for(const mode of ['cancel','deadline','memory']){
   const client=new MediaClient(workerPath);
   // Finish a small request first so cancellation happens in an initialized
   // worker performing the deliberately expensive XML/raster job.
   await client.run({type:'image',input:${JSON.stringify(resolve('src/connectors/testing/media/formats/static.svg'))},output:${JSON.stringify(directory)}+'/'+mode+'-warm.png',conversion:'svg',page:0,font:${JSON.stringify(font)}},new AbortController().signal,30000);
   const pid=client.pid,abort=new AbortController();let exceeded=false;
   const memory=new MediaMemoryMonitor(()=>client.pid?[client.pid]:[],()=>{exceeded=true;abort.abort();},undefined,mode==='memory'?1:1024*1024*1024);
   const start=performance.now();memory.start();
   const request=client.run({type:'image',input:${JSON.stringify(directory)}+'/slow.svg',output:${JSON.stringify(directory)}+'/'+mode+'.png',conversion:'svg',page:0,font:${JSON.stringify(font)}},abort.signal,mode==='deadline'?150:30000);
   const timer=mode==='cancel'?setTimeout(()=>abort.abort(),300):undefined;
   try{await request;throw Error('Slow fixture unexpectedly completed');}catch(error){if(!['preview-cancelled','preview-timeout'].includes(error.message))throw error;}
   finally{if(timer)clearTimeout(timer);memory.stop();await client.stop();}
   let gone=false;try{process.kill(pid,0);}catch(error){gone=error.code==='ESRCH';}
   if(!gone)throw Error('Owned utility was not reaped');
   runs.push({mode,elapsedMs:Math.round(performance.now()-start),peakBytes:memory.peak,samples:memory.samples,exceeded,pidGone:gone});
  }
  const {MediaPipeline}=await import('./out/main/owned-media-pipeline.mjs');
  const fs=require('node:fs/promises'),crypto=require('node:crypto');
  const sourceRoot=${JSON.stringify(directory)}+'/source',relative='account/clip.avi';await fs.mkdir(sourceRoot+'/account',{recursive:true});
  const sourceBytes=await fs.readFile(${JSON.stringify(resolve('src/connectors/testing/media/formats/clip.avi'))});await fs.writeFile(sourceRoot+'/'+relative,sourceBytes);const info=await fs.lstat(sourceRoot+'/'+relative);
  const measured=[];const pipeline=new MediaPipeline({root:${JSON.stringify(directory)}+'/cache',workerPath,font:${JSON.stringify(font)},helpers:async()=>({ffmpeg:${JSON.stringify(resolve('resources/reader-media/ffmpeg'))}+'/'+process.arch+'/ffmpeg',ffprobe:${JSON.stringify(resolve('resources/reader-media/ffmpeg'))}+'/'+process.arch+'/ffprobe'}),current:()=>true,measured:(peakBytes,samples)=>measured.push({peakBytes,samples})});
  try{const preview=await pipeline.prepare({root:sourceRoot,account:'account',relative,identity:{device:info.dev,inode:info.ino,size:info.size,mtimeMs:info.mtimeMs},digest:crypto.createHash('sha256').update(sourceBytes).digest('hex'),source:'gmail',recordId:'owned',fileId:'a'.repeat(64),fingerprint:'owned',mime:'video/x-msvideo',uti:null},0,false,'owned');if(preview.entry.mimeType!=='video/mp4')throw Error('Pipeline output mismatch');await pipeline.release('owned');}
  finally{await pipeline.stop();}
  return {aggregateJobMemory:measured,lifecycle:runs,arch:process.arch,electron:process.versions.electron,asar:app.getAppPath().endsWith('.asar'),results};
 })();
 const window=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});await window.loadURL('data:text/html,<title>Owned ASAR packaging probe</title>');
});
`,
  );
  const archive = join(directory, 'app.asar');
  await finished(
    await createPackageWithOptions(stage, archive, { unpack: '**/*.{node,dylib}', unpackDir: 'node_modules/@img' }),
  );
  application = await electron.launch({
    ...(executable ? { executablePath: executable } : {}),
    args: [archive, `--user-data-dir=${join(directory, 'profile')}`],
  });
  await application.firstWindow();
  const result = await application.evaluate(() => globalThis.packagingProbe);
  assert.equal(result.electron, '44.3.0');
  assert.equal(result.asar, true);
  assert.equal(result.results.length, 4);
  assert.equal(result.results[1].pages, 2);
  assert.equal(result.results[1].page, 1);
  assert.equal(result.results[2].pages, 2);
  for (const image of result.results) {
    assert.equal(image.width, 128);
    assert.equal(image.height, 96);
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  await application?.close();
  await rm(directory, { recursive: true, force: true });
}
