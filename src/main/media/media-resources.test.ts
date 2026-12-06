import { EventEmitter } from 'node:events';
import { resolve, join, basename } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import lock from '../../../reader-media.lock.json';
const native = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));
vi.mock('../../shared/node/ownedProcess', () => ({ spawnOwned: native.spawn }));
import { verifiedMediaHelpers } from './media-resources';
class Child extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly pid = 101;
  kill(): boolean {
    return true;
  }
  close(code: number): void {
    this.emit('exit', code);
    this.emit('close', code);
  }
}
let children: Child[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  children = [];
  native.spawn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});
it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
  'accepts verified Windows helper versions after an eleven-second cold process creation delay',
  async () => {
    native.spawn.mockImplementation((file: string) => {
      const child = new Child();
      children.push(child);
      setTimeout(() => {
        child.stdout.emit(
          'data',
          Buffer.from(basename(file, '.exe') + ' version ' + lock.sources.ffmpeg.version + ' --disable-network'),
        );
        child.close(0);
      }, 11_000);
      return child;
    });
    const root = resolve('resources/reader-media');
    let settled = false;
    const result = verifiedMediaHelpers(root).then(
      (value) => {
        settled = true;
        return { value };
      },
      (error) => {
        settled = true;
        return { error: (error as Error).message };
      },
    );
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.waitFor(() => expect(children.length === 2 || settled).toBe(true));
    if (children.length === 2) await vi.advanceTimersByTimeAsync(11_000);
    expect(await result).toEqual({
      value: { ffmpeg: join(root, 'ffmpeg/arm64/ffmpeg.exe'), ffprobe: join(root, 'ffmpeg/arm64/ffprobe.exe') },
    });
  },
);
it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
  'times out an unresponsive Windows version check and waits for owned close',
  async () => {
    native.spawn.mockImplementation(() => {
      const child = new Child();
      children.push(child);
      return child;
    });
    let settled = false;
    const result = verifiedMediaHelpers(resolve('resources/reader-media')).then(
      () => {
        settled = true;
        return 'success';
      },
      (error) => {
        settled = true;
        return (error as Error).message;
      },
    );
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(21_000);
    expect(settled).toBe(false);
    children[0]!.close(130);
    expect(await result).toBe('preview-timeout');
  },
);
