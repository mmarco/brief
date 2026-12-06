import { afterEach, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { nativeMediaProcess } from '../src/main/media/media-av';

const require = createRequire(import.meta.url);
const lock = JSON.parse(readFileSync(new URL('../reader-media.lock.json', import.meta.url), 'utf8')) as {
  sources: { pdfjs: { sha256: string } };
  artifacts?: Record<
    string,
    {
      target: string;
      outputs: Record<string, string>;
      ffmpegFlags: string[];
      pdfjsFiles: { path: string; sha256: string }[];
    }
  >;
};
const root =
  process.env.BRIEF_MEDIA_CONTRACT_ROOT ?? fileURLToPath(new URL('../resources/reader-media/', import.meta.url));
const artifact = lock.artifacts?.['win32-arm64'];
const helpers = {
  ffmpeg: join(root, 'ffmpeg', 'arm64', 'ffmpeg.exe'),
  ffprobe: join(root, 'ffmpeg', 'arm64', 'ffprobe.exe'),
};
const native = process.platform === 'win32' && process.arch === 'arm64';
const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});
it('requires a separate pinned Windows ARM64 build without Darwin acceleration or network support', () => {
  expect(artifact).toMatchObject({ target: 'win32-arm64' });
  expect(artifact!.ffmpegFlags).toEqual(
    expect.arrayContaining(['--disable-network', '--disable-gpl', '--disable-nonfree', '--disable-version3']),
  );
  expect(artifact!.ffmpegFlags.join(' ')).not.toMatch(/darwin|videotoolbox|enable-gpl|enable-nonfree/);
  expect(lock.sources.pdfjs.sha256).toBe('98c5832ffe7af4edd59853476a478c0d4d4d76dd49c1701f4c86f7182725cdf9');
});
it.runIf(native)('verifies the actual native FFmpeg and ffprobe bytes and complete PDF payload', () => {
  const { requireArm64 } = require('../scripts/windows/native-artifact.cjs');
  for (const [name, file] of Object.entries(helpers))
    expect(requireArm64(file)).toMatchObject({ arch: 'arm64', sha256: artifact!.outputs[name] });
  const recipe = JSON.parse(
    readFileSync(new URL('../resources/reader-media-recipes/windows-arm64.json', import.meta.url), 'utf8'),
  ) as { noticeFiles: { path: string; sha256: string }[] };
  expect(recipe.noticeFiles.length).toBeGreaterThanOrEqual(10);
  for (const entry of recipe.noticeFiles)
    expect(
      createHash('sha256')
        .update(readFileSync(join(root, 'notices', entry.path)))
        .digest('hex'),
      entry.path,
    ).toBe(entry.sha256);
  expect(artifact!.pdfjsFiles.length).toBeGreaterThan(180);
  for (const entry of artifact!.pdfjsFiles)
    expect(
      createHash('sha256')
        .update(readFileSync(join(root, 'pdfjs', entry.path)))
        .digest('hex'),
      entry.path,
    ).toBe(entry.sha256);
});
it.runIf(native)(
  'reports required decoders and encoders while refusing network protocols in the actual binary',
  async () => {
    const signal = new AbortController().signal;
    const configuration = await nativeMediaProcess(helpers.ffmpeg, ['-hide_banner', '-buildconf'], signal, 15000);
    expect(configuration).toContain('--disable-network');
    expect(configuration).not.toMatch(/--enable-(gpl|nonfree|version3|videotoolbox)/);
    const decoders = await nativeMediaProcess(helpers.ffmpeg, ['-hide_banner', '-decoders'], signal, 15000);
    for (const codec of [
      'h264',
      'hevc',
      'vp8',
      'vp9',
      'mpeg4',
      'mpeg2video',
      'wmv2',
      'flv',
      'aac',
      'mp3',
      'opus',
      'vorbis',
      'pcm_s16le',
      'flac',
      'alac',
    ])
      expect(decoders).toMatch(new RegExp('\\s' + codec + '\\s'));
    const encoders = await nativeMediaProcess(helpers.ffmpeg, ['-hide_banner', '-encoders'], signal, 15000);
    for (const codec of ['aac', 'libvpx-vp9', 'libopus']) expect(encoders).toMatch(new RegExp('\\s' + codec + '\\s'));
    const protocols = await nativeMediaProcess(helpers.ffmpeg, ['-hide_banner', '-protocols'], signal, 15000);
    expect(protocols).toMatch(/\bfile\b/);
    expect(protocols).not.toMatch(/^\s*(?:https?|tcp|udp|tls|ftp|srt|rist)\s*$/m);
  },
  30000,
);
it.runIf(native)(
  'converts the owned audio/video formats with the locked native helpers',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-media-contract-'));
    temporary.push(dir);
    for (const name of [
      'tone.wav',
      'tone.flac',
      'tone.aac',
      'tone.m4a',
      'tone.ogg',
      'tone.mp3',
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
    ]) {
      const audio = name.startsWith('tone.'),
        output = join(dir, name + (audio ? '.m4a' : '.webm')),
        signal = new AbortController().signal;
      await nativeMediaProcess(
        helpers.ffmpeg,
        [
          '-hide_banner',
          '-v',
          'error',
          '-nostdin',
          '-y',
          '-protocol_whitelist',
          'file,pipe',
          '-threads',
          '2',
          '-i',
          resolve('src/connectors/testing/media/formats', name),
          ...(audio
            ? ['-vn', '-c:a', 'aac']
            : ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus']),
          output,
        ],
        signal,
        30000,
        output,
      );
      const probe = JSON.parse(
        await nativeMediaProcess(
          helpers.ffprobe,
          ['-v', 'error', '-show_streams', '-of', 'json', output],
          signal,
          15000,
        ),
      ) as { streams: { codec_name: string }[] };
      expect(
        probe.streams.some((stream) => stream.codec_name === (audio ? 'aac' : 'vp9')),
        name,
      ).toBe(true);
    }
  },
  120000,
);
