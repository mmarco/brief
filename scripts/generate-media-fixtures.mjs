/** Test-only synthetic assets, encoded by the pinned Electron renderer. */
import { _electron as electron } from 'playwright';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = await mkdtemp(join(tmpdir(), 'brief-media-assets-'));
let app;
try {
  const entry = join(dir, 'main.cjs');
  await writeFile(
    entry,
    "const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const w=new BrowserWindow();w.loadURL('data:text/html,<title>Synthetic media fixture</title>');});",
  );
  app = await electron.launch({ args: [entry, `--user-data-dir=${join(dir, 'profile')}`] });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.title === 'Synthetic media fixture');
  const assets = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    let frame = 0;
    const draw = () => {
      ctx.fillStyle = '#287d8e';
      ctx.fillRect(0, 0, 128, 96);
      ctx.fillStyle = '#eee6a4';
      ctx.fillRect(10 + (frame++ % 30), 20, 24, 24);
    };
    draw();
    const png = canvas.toDataURL('image/png').split(',')[1],
      jpg = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
    const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const done = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.start();
    const timer = setInterval(draw, 50);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    recorder.stop();
    clearInterval(timer);
    await done;
    return { png, jpg, webm: Array.from(new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer())) };
  });
  const out = 'src/connectors/testing/media';
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'photo.png'), Buffer.from(assets.png, 'base64'));
  await writeFile(join(out, 'photo.jpg'), Buffer.from(assets.jpg, 'base64'));
  await writeFile(join(out, 'clip.webm'), Buffer.from(assets.webm));
  process.stdout.write('Generated original synthetic PNG, JPEG and VP8 WebM test fixtures.\n');
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
