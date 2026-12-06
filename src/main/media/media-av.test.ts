import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import { readMediaProbe, normalizationPlan, normalizeMedia, probeArgs } from './media-av';
const nativeMocks = vi.hoisted(() => ({ spawn: vi.fn(), stat: vi.fn() }));
vi.mock('../../shared/node/ownedProcess', () => ({ spawnOwned: nativeMocks.spawn }));
vi.mock('node:fs/promises', () => ({ stat: nativeMocks.stat }));
class OwnedChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly kill = vi.fn(() => true);
  constructor(readonly pid: number) {
    super();
  }
  close(code: number): void {
    this.emit('exit', code);
    this.emit('close', code);
  }
}
let children: OwnedChild[] = [];
beforeEach(() => {
  children = [];
  nativeMocks.spawn.mockReset();
  nativeMocks.stat.mockReset();
  nativeMocks.stat.mockResolvedValue({ size: 16 });
  nativeMocks.spawn.mockImplementation(() => {
    const child = new OwnedChild(100 + children.length);
    children.push(child);
    return child;
  });
});
const probe = (codec = 'h264', pixel = 'yuv420p') => ({
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2' },
  streams: [
    {
      index: 0,
      codec_type: 'video',
      codec_name: codec,
      pix_fmt: pixel,
      width: 128,
      height: 96,
      avg_frame_rate: '20/1',
    },
    { index: 1, codec_type: 'audio', codec_name: 'aac' },
  ],
});
it('allowlists single-file inputs and refuses playlists, missing duration and unsupported streams', () => {
  const args = probeArgs('/owned/input');
  expect(args).toContain('file');
  expect(args).toContain('0');
  expect(args.join(' ')).not.toContain('http,');
  for (const format of ['hls', 'concat', 'dash', 'image2'])
    expect(() =>
      readMediaProbe(JSON.stringify({ ...probe(), format: { format_name: format, duration: '2' } })),
    ).toThrow('preview-unsupported');
  expect(() =>
    readMediaProbe(JSON.stringify({ ...probe(), format: { format_name: 'mov', duration: '3601' } })),
  ).toThrow('preview-duration-limit');
  expect(() => readMediaProbe(JSON.stringify({ ...probe(), format: { format_name: 'mov', duration: 'N/A' } }))).toThrow(
    'preview-unsupported',
  );
  expect(() => readMediaProbe(JSON.stringify({ ...probe(), streams: [] }))).toThrow('preview-unsupported');
});
it('remuxes compatible streams and normalizes once after a native codec failure', () => {
  expect(normalizationPlan(probe(), 'video', false)).toMatchObject({ remux: true, mimeType: 'video/mp4' });
  expect(normalizationPlan(probe('vp9'), 'video', false)).toMatchObject({ remux: false });
  const force = normalizationPlan(probe(), 'video', true);
  expect(force.remux).toBe(false);
  expect(force.args).toContain('h264_videotoolbox');
  expect(force.args).toContain('20');
  const webm = normalizationPlan(probe(), 'video', true, true);
  expect(webm.mimeType).toBe('video/webm');
  expect(webm.args).toContain('libvpx-vp9');
  expect(webm.args).toContain('libopus');
  expect(normalizationPlan(probe(), 'audio', true)).toMatchObject({ remux: false, mimeType: 'audio/mp4' });
  expect(() => normalizationPlan({ ...probe(), streams: [] }, 'audio', true)).toThrow('preview-unsupported');
});
it('normalizes high resolution or frame rate instead of remuxing beyond display limits', () => {
  const large = probe();
  large.streams[0]!.width = 3840;
  large.streams[0]!.height = 2160;
  expect(normalizationPlan(large, 'video', false)).toMatchObject({ remux: false, limited: true });
  const fast = probe();
  fast.streams[0]!.avg_frame_rate = '60/1';
  const plan = normalizationPlan(fast, 'video', false);
  expect(plan).toMatchObject({ remux: false, limited: true });
  expect(plan.args[plan.args.indexOf('-r') + 1]).toBe('30');
  expect(normalizationPlan(probe('mpeg4'), 'video', false)).toMatchObject({ remux: false, limited: false });
});
it('waits for the failed hardware encoder to close before one WebM retry and validates its output', async () => {
  const result = normalizeMedia(
    { ffmpeg: 'owned-ffmpeg', ffprobe: 'owned-ffprobe' },
    '/owned/input',
    '/owned/output',
    'video',
    true,
    new AbortController().signal,
  );
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0]!.stdout.emit('data', Buffer.from(JSON.stringify(probe())));
  children[0]!.close(0);
  await vi.waitFor(() => expect(children).toHaveLength(2));
  expect(nativeMocks.spawn.mock.calls[1]![1]).toContain('h264_videotoolbox');
  children[1]!.emit('exit', 1);
  await Promise.resolve();
  expect(children).toHaveLength(2);
  children[1]!.emit('close', 1);
  await vi.waitFor(() => expect(children).toHaveLength(3));
  expect(nativeMocks.spawn.mock.calls[2]![1]).toEqual(expect.arrayContaining(['libvpx-vp9', 'libopus', 'webm']));
  children[2]!.close(0);
  await vi.waitFor(() => expect(children).toHaveLength(4));
  expect(nativeMocks.spawn.mock.calls[3]![1]).toEqual(probeArgs('/owned/output'));
  children[3]!.stdout.emit(
    'data',
    Buffer.from(JSON.stringify({ ...probe('vp9'), format: { format_name: 'matroska,webm', duration: '2' } })),
  );
  children[3]!.close(0);
  await expect(result).resolves.toMatchObject({ mimeType: 'video/webm', width: 128, height: 96 });
  expect(nativeMocks.spawn.mock.calls.map((call) => call[0])).toEqual([
    'owned-ffprobe',
    'owned-ffmpeg',
    'owned-ffmpeg',
    'owned-ffprobe',
  ]);
});
it('kills an aborted encoder, waits for close and rejects without a WebM retry', async () => {
  const controller = new AbortController();
  const result = normalizeMedia(
    { ffmpeg: 'owned-ffmpeg', ffprobe: 'owned-ffprobe' },
    '/owned/input',
    '/owned/output',
    'video',
    true,
    controller.signal,
  );
  let settled = false;
  void result.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0]!.stdout.emit('data', Buffer.from(JSON.stringify(probe())));
  children[0]!.close(0);
  await vi.waitFor(() => expect(children).toHaveLength(2));
  controller.abort();
  expect(children[1]!.kill).toHaveBeenCalledTimes(1);
  expect(children[1]!.kill).toHaveBeenCalledWith('SIGKILL');
  children[1]!.emit('exit', 1);
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(children).toHaveLength(2);
  children[1]!.emit('close', 1);
  await expect(result).rejects.toThrow('preview-cancelled');
  expect(nativeMocks.spawn).toHaveBeenCalledTimes(2);
});
