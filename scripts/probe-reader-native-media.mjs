/** Actual pinned codec/cancellation matrix, all inputs/outputs owned and synthetic. */
import { normalizeMedia, nativeMediaProcess, probeArgs, readMediaProbe } from '../src/main/media/media-av.ts';
import { mkdtemp, rm, readFile, writeFile, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root = process.argv[2];
if (!root?.startsWith('/')) throw Error('Pass absolute pinned FFmpeg directory');
const helpers = { ffmpeg: join(root, 'ffmpeg'), ffprobe: join(root, 'ffprobe') };
const directory = await mkdtemp(join(tmpdir(), 'brief-native-media-probe-'));
const fixtures = resolve('src/connectors/testing/media/formats');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
try {
  const results = [];
  for (const name of [
    'clip.mp4',
    'clip.mkv',
    'clip.avi',
    'clip.wmv',
    'clip.flv',
    'clip.mpeg',
    'clip.3gp',
    'unsupported.mp4',
    'unsupported.mov',
    'clip-vp9-opus.webm',
    'tone.mp3',
    'tone.m4a',
    'tone.aac',
    'tone.ogg',
    'tone.wav',
    'tone.flac',
  ]) {
    const input = join(fixtures, name),
      before = hash(await readFile(input)),
      kind = name.startsWith('tone.') ? 'audio' : 'video';
    const output = join(directory, name + '.preview');
    const prepared = await normalizeMedia(
      helpers,
      input,
      output,
      kind,
      name.startsWith('unsupported.'),
      new AbortController().signal,
    );
    const probe = readMediaProbe(
      await nativeMediaProcess(helpers.ffprobe, probeArgs(output), new AbortController().signal, 10000),
    );
    assert.equal(hash(await readFile(input)), before);
    assert.equal(prepared.pages, 1);
    results.push({
      name,
      mimeType: prepared.mimeType,
      codecs: probe.streams.map((stream) => stream.codec_name),
      duration: probe.format.duration,
    });
  }
  // A MOV declaring an external data reference may only reference an owned
  // sentinel for this probe. Production's fixed flags must refuse that path.
  const reference = join(directory, 'owned-reference.mov'),
    external = join(directory, 'external-reference.mov');
  const movie = await readFile(join(fixtures, 'unsupported.mov'));
  await writeFile(reference, movie);
  function atoms(bytes) {
    const out = [];
    for (let offset = 0; offset + 8 <= bytes.length;) {
      const size = bytes.readUInt32BE(offset),
        type = bytes.toString('ascii', offset + 4, offset + 8);
      if (size < 8 || offset + size > bytes.length) throw Error('Invalid owned MOV atom');
      const body = bytes.subarray(offset + 8, offset + size);
      let next = body;
      if (['moov', 'trak', 'mdia', 'minf', 'dinf'].includes(type)) next = atoms(body);
      else if (type === 'dref') next = Buffer.concat([body.subarray(0, 8), atoms(body.subarray(8))]);
      else if (type === 'url ') next = Buffer.concat([Buffer.alloc(4), Buffer.from(reference + '\0')]);
      else if (type === 'mdat') next = Buffer.alloc(body.length);
      const header = Buffer.alloc(8);
      header.writeUInt32BE(next.length + 8);
      header.write(type, 4);
      out.push(header, next);
      offset += size;
    }
    return Buffer.concat(out);
  }
  await writeFile(external, atoms(movie));
  await assert.rejects(
    normalizeMedia(helpers, external, join(directory, 'external-output'), 'video', true, new AbortController().signal),
  );
  for (const [name, body] of [
    ['playlist.m3u8', '#EXTM3U\n#EXTINF:1,\n' + reference + '\n'],
    ['concat.ffconcat', 'ffconcat version 1.0\nfile ' + JSON.stringify(reference) + '\n'],
  ]) {
    const path = join(directory, name);
    await writeFile(path, body);
    await assert.rejects(
      normalizeMedia(helpers, path, join(directory, name + '.preview'), 'video', true, new AbortController().signal),
    );
  }
  const corrupt = join(directory, 'corrupt');
  await writeFile(corrupt, 'Owned non-media');
  await assert.rejects(
    normalizeMedia(helpers, corrupt, join(directory, 'bad-preview'), 'video', true, new AbortController().signal),
  );
  // Sparse owned files exercise the real size/duration policy without retaining
  // gigabytes in the repository or allocating the corresponding input in RAM.
  const oversized = join(directory, 'oversized'),
    large = await open(oversized, 'wx');
  await large.truncate(1024 * 1024 * 1024 + 1);
  await large.close();
  let spawned = 0;
  await assert.rejects(
    normalizeMedia(
      helpers,
      oversized,
      join(directory, 'too-large'),
      'video',
      true,
      new AbortController().signal,
      () => spawned++,
    ),
    /preview-input-limit/,
  );
  assert.equal(spawned, 0);
  const wav = join(directory, 'long.wav'),
    header = Buffer.alloc(44),
    durationBytes = 3601 * 8000 * 2;
  header.write('RIFF');
  header.writeUInt32LE(36 + durationBytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(durationBytes, 40);
  await writeFile(wav, header);
  const long = await open(wav, 'r+');
  await long.truncate(44 + durationBytes);
  await long.close();
  await assert.rejects(
    normalizeMedia(helpers, wav, join(directory, 'too-long'), 'audio', true, new AbortController().signal),
    /preview-duration-limit/,
  );
  const high = join(directory, 'high.avi'),
    highOutput = join(directory, 'high-preview');
  await nativeMediaProcess(
    helpers.ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=2560x1440:r=60:d=0.5',
      '-c:v',
      'mpeg4',
      '-threads',
      '2',
      high,
    ],
    new AbortController().signal,
    30000,
  );
  const limited = await normalizeMedia(helpers, high, highOutput, 'video', false, new AbortController().signal);
  const bounded = readMediaProbe(
    await nativeMediaProcess(helpers.ffprobe, probeArgs(highOutput), new AbortController().signal, 10000),
  );
  const v = bounded.streams.find((s) => s.codec_type === 'video');
  assert.equal(limited.limited, true);
  assert.ok(v.width <= 1920 && v.height <= 1080);
  assert.ok(Math.abs(v.width / v.height - 16 / 9) < 0.02);
  const [n, d] = v.avg_frame_rate.split('/').map(Number);
  assert.ok(n / d <= 30);
  assert.ok(Math.abs(Number(bounded.format.duration) - 0.5) < 0.1);
  // These owned helper programs exercise bounded diagnostics and sparse output
  // growth in the actual supervisor, with no production command-selection API.
  await assert.rejects(
    nativeMediaProcess(
      process.execPath,
      ['-e', 'process.stdout.write(Buffer.alloc(100000));setInterval(()=>{},1000)'],
      new AbortController().signal,
      3000,
    ),
    /preview-diagnostic-limit/,
  );
  const growth = join(directory, 'growth');
  await assert.rejects(
    nativeMediaProcess(
      process.execPath,
      [
        '-e',
        'const fs=require("node:fs");const fd=fs.openSync(process.argv[1],"wx");fs.ftruncateSync(fd,512*1024*1024);fs.closeSync(fd);setInterval(()=>{},1000)',
        growth,
      ],
      new AbortController().signal,
      3000,
      growth,
    ),
    /preview-output-limit/,
  );
  await assert.rejects(
    nativeMediaProcess(
      helpers.ffmpeg,
      ['-v', 'error', '-nostdin', '-stream_loop', '-1', '-re', '-i', join(fixtures, 'clip.mp4'), '-f', 'null', '-'],
      new AbortController().signal,
      150,
    ),
    /preview-timeout/,
  );
  // Feed a real process indefinitely, then release its only lease. The process
  // promise settles only on close; it is not a mocked abortable decoder.
  const abort = new AbortController();
  const started = performance.now();
  const processing = nativeMediaProcess(
    helpers.ffmpeg,
    ['-v', 'error', '-nostdin', '-stream_loop', '-1', '-re', '-i', join(fixtures, 'clip.mp4'), '-f', 'null', '-'],
    abort.signal,
    10000,
  );
  setTimeout(() => abort.abort(), 150);
  await assert.rejects(processing, /preview-cancelled/);
  const cancellationMs = Math.round(performance.now() - started);
  assert.ok(cancellationMs < 2000);
  const macho = await readFile(helpers.ffmpeg);
  const helperArch = macho.readUInt32LE(4) === 0x0100000c ? 'arm64' : 'x64';
  console.log(
    JSON.stringify(
      {
        hostArch: process.arch,
        helperArch,
        results,
        corrupt: 'refused',
        limits: {
          input: '1 GiB + 1 byte refused before spawn',
          duration: '3601-second sparse WAV refused',
          output: '512 MiB sparse helper output stopped',
          diagnostics: '100,000-byte helper output stopped',
          video: { width: v.width, height: v.height, fps: n / d, duration: bounded.format.duration },
          deadline: 'real FFmpeg reaped',
        },
        externalReferences: 'MOV data reference, HLS playlist and concat refused',
        actualProcessCancellationMs: cancellationMs,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
