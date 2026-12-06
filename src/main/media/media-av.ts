/** Fixed native policy, never renderer-selected commands, paths or protocols. */
import { spawnOwned as spawn } from '../../shared/node/ownedProcess';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { MEDIA_POLICY } from './media-policy';
export interface ProbeStream {
  index: number;
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  avg_frame_rate?: string;
}
export interface MediaProbe {
  format: { format_name: string; duration: string };
  streams: ProbeStream[];
}
export interface AvOutput {
  mimeType: 'video/mp4' | 'video/webm' | 'audio/mp4';
  pages: 1;
  page: 0;
  limited: boolean;
  width?: number;
  height?: number;
}
const demuxers = 'aac,avi,flac,flv,matroska,mov,mp3,mpeg,mpegts,ogg,wav,asf,h263';
export const safeInputArgs = ['-protocol_whitelist', 'file', '-format_whitelist', demuxers] as const;
export function probeArgs(input: string): string[] {
  return [
    '-v',
    'error',
    ...safeInputArgs,
    '-enable_drefs',
    '0',
    '-use_absolute_path',
    '0',
    '-show_entries',
    'format=format_name,duration:stream=index,codec_type,codec_name,width,height,pix_fmt,avg_frame_rate',
    '-of',
    'json',
    input,
  ];
}
export function readMediaProbe(value: string): MediaProbe {
  let probe: MediaProbe;
  try {
    probe = JSON.parse(value) as MediaProbe;
  } catch {
    throw Error('preview-unsupported');
  }
  if (
    !probe.format ||
    !demuxers.split(',').includes(probe.format.format_name?.split(',')[0] ?? '') ||
    !Array.isArray(probe.streams) ||
    probe.streams.length > 64
  )
    throw Error('preview-unsupported');
  const duration = Number(probe.format.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw Error('preview-unsupported');
  if (duration > MEDIA_POLICY.duration) throw Error('preview-duration-limit');
  if (!probe.streams.some((stream) => ['audio', 'video'].includes(stream.codec_type) && stream.codec_name !== 'none'))
    throw Error('preview-unsupported');
  return probe;
}
export function normalizationPlan(
  probe: MediaProbe,
  kind: 'audio' | 'video',
  force: boolean,
  webm = false,
): { args: string[]; mimeType: AvOutput['mimeType']; remux: boolean; limited: boolean } {
  const video = probe.streams.find((stream) => stream.codec_type === 'video'),
    audio = probe.streams.find((stream) => stream.codec_type === 'audio');
  if ((kind === 'video' && !video) || (kind === 'audio' && !audio)) throw Error('preview-unsupported');
  const videoMap = kind === 'video' ? ['-map', '0:v:0', '-map', '0:a:0?'] : ['-map', '0:a:0', '-vn'];
  const [numerator, denominator] = (video?.avg_frame_rate ?? '0/0').split('/').map(Number);
  const originalRate =
    numerator && denominator && Number.isFinite(numerator / denominator) ? numerator / denominator : 0;
  const rate = originalRate > 0 ? Math.min(30, originalRate) : 30;
  const withinVideoBudget =
    !!video &&
    (video.width ?? 0) > 0 &&
    (video.height ?? 0) > 0 &&
    (video.width ?? 0) <= 1920 &&
    (video.height ?? 0) <= 1080 &&
    originalRate > 0 &&
    originalRate <= 30;
  const remux =
    !force &&
    kind === 'video' &&
    withinVideoBudget &&
    ((video.codec_name === 'h264' &&
      video.pix_fmt === 'yuv420p' &&
      (!audio || ['aac', 'mp3'].includes(audio.codec_name))) ||
      (['vp8', 'vp9'].includes(video.codec_name) && (!audio || ['opus', 'vorbis'].includes(audio.codec_name))));
  const outputWebm = kind === 'video' && (webm || (remux && ['vp8', 'vp9'].includes(video!.codec_name)));
  const filter = "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
  const encoding = remux
    ? ['-c', 'copy']
    : kind === 'audio'
      ? ['-c:a', 'aac', '-b:a', '160k']
      : outputWebm
        ? [
            '-vf',
            filter,
            '-r',
            String(rate),
            '-c:v',
            'libvpx-vp9',
            '-deadline',
            'good',
            '-cpu-used',
            '4',
            '-crf',
            '32',
            '-b:v',
            '0',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'libopus',
            '-b:a',
            '128k',
          ]
        : [
            '-vf',
            filter,
            '-r',
            String(rate),
            '-c:v',
            'h264_videotoolbox',
            '-allow_sw',
            '1',
            '-profile:v',
            'main',
            '-pix_fmt',
            'yuv420p',
            '-b:v',
            '4M',
            '-c:a',
            'aac',
            '-b:a',
            '160k',
          ];
  return {
    args: [
      ...videoMap,
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-sn',
      '-dn',
      ...encoding,
      '-threads',
      String(MEDIA_POLICY.threads),
      '-filter_threads',
      '1',
      '-fs',
      String(MEDIA_POLICY.avOutput),
      ...(outputWebm ? ['-f', 'webm'] : ['-movflags', '+faststart', '-f', 'mp4']),
    ],
    mimeType: kind === 'audio' ? 'audio/mp4' : outputWebm ? 'video/webm' : 'video/mp4',
    remux,
    limited:
      !remux &&
      kind === 'video' &&
      !!video &&
      ((video.width ?? 0) > 1920 || (video.height ?? 0) > 1080 || originalRate > 30),
  };
}
/** Main owns the returned child, its deadline, output growth and exit promise. */
export function nativeMediaProcess(
  binary: string,
  args: string[],
  signal: AbortSignal,
  deadlineMs: number,
  output?: string,
  observe?: (pid: number, active: boolean) => void,
): Promise<string> {
  if (signal.aborted) return Promise.reject(Error('preview-cancelled'));
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env:
        process.platform === 'win32'
          ? {
              SystemRoot: process.env.SystemRoot,
              WINDIR: process.env.WINDIR,
              PATH: join(process.env.SystemRoot!, 'System32'),
              LANG: 'C',
              LC_ALL: 'C',
            }
          : { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
      windowsHide: true,
    });
    if (child.pid) observe?.(child.pid, true);
    let stdout = '',
      stderr = '',
      failure: Error | undefined,
      ended = false,
      exited = false;
    const stop = (code: string) => {
      if (ended) return;
      failure ??= Error(code);
      if (!exited) child.kill('SIGKILL');
    };
    const abort = () => stop('preview-cancelled');
    signal.addEventListener('abort', abort, { once: true });
    const deadline = setTimeout(() => stop('preview-timeout'), deadlineMs);
    const growth = output
      ? setInterval(() => {
          void stat(output).then(
            (info) => {
              if (info.size >= MEDIA_POLICY.avOutput) stop('preview-output-limit');
            },
            () => undefined,
          );
        }, 100)
      : undefined;
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length + chunk.length > 64 * 1024) {
        stop('preview-diagnostic-limit');
        return;
      }
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });
    child.once('exit', () => {
      exited = true;
      if (child.pid) observe?.(child.pid, false);
    });
    child.once('error', () => {
      failure ??= Error('preview-helper-unavailable');
    });
    child.once('close', (code) => {
      ended = true;
      if (child.pid) observe?.(child.pid, false);
      clearTimeout(deadline);
      if (growth) clearInterval(growth);
      signal.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code !== 0) reject(Error('preview-unsupported'));
      else resolve(stdout);
      // Native diagnostics are bounded and never sent to the renderer or source log.
      stderr = '';
    });
  });
}
export async function normalizeMedia(
  helpers: { ffmpeg: string; ffprobe: string },
  input: string,
  output: string,
  kind: 'audio' | 'video',
  force: boolean,
  signal: AbortSignal,
  observe?: (pid: number, active: boolean) => void,
): Promise<AvOutput> {
  if ((await stat(input)).size > MEDIA_POLICY.avInput) throw Error('preview-input-limit');
  const probe = readMediaProbe(
    await nativeMediaProcess(helpers.ffprobe, probeArgs(input), signal, MEDIA_POLICY.probeMs, undefined, observe),
  );
  let plan = normalizationPlan(probe, kind, force);
  const end = Date.now() + (plan.remux ? MEDIA_POLICY.remuxMs : MEDIA_POLICY.transcodeMs);
  const mov = probe.format.format_name.split(',')[0] === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : [];
  const run = () =>
    nativeMediaProcess(
      helpers.ffmpeg,
      [
        '-hide_banner',
        '-v',
        'error',
        '-nostdin',
        '-y',
        ...safeInputArgs,
        ...mov,
        '-threads',
        String(MEDIA_POLICY.threads),
        '-i',
        input,
        ...plan.args,
        output,
      ],
      signal,
      Math.max(1, end - Date.now()),
      output,
      observe,
    );
  try {
    await run();
  } catch (error) {
    if (signal.aborted || plan.remux || kind !== 'video' || plan.mimeType === 'video/webm' || Date.now() >= end)
      throw error;
    plan = normalizationPlan(probe, kind, true, true);
    await run();
  }
  const size = (await stat(output)).size;
  if (size <= 0 || size >= MEDIA_POLICY.avOutput) throw Error('preview-output-limit');
  const normalized = readMediaProbe(
    await nativeMediaProcess(helpers.ffprobe, probeArgs(output), signal, MEDIA_POLICY.probeMs, undefined, observe),
  );
  const video = normalized.streams.find((stream) => stream.codec_type === 'video');
  if (video && ((video.width ?? 0) > 1920 || (video.height ?? 0) > 1080)) throw Error('preview-output-limit');
  return {
    mimeType: plan.mimeType,
    pages: 1,
    page: 0,
    limited: plan.limited,
    ...(video?.width && video.height ? { width: video.width, height: video.height } : {}),
  };
}
