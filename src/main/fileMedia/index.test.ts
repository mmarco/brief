import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { preparePage, setVisionDirectory, visionInstalled, VISION_RECIPE } from './index';

const fork = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ utilityProcess: { fork } }));

describe('local file media', () => {
  it('retains extracted text if the isolated PDF renderer exits before returning a raster', async () => {
    const child = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
      postMessage: vi.fn((data: unknown) => {
        if (data === 'render') return;
        child.emit('message', { partial: { pageCount: 2, nativeText: 'Invoice total' } });
        child.emit('exit', 1);
      }),
    });
    fork.mockReturnValueOnce(child);
    const result = await preparePage(new Uint8Array([1]), 'application/pdf', 1, new AbortController().signal);
    expect(result).toEqual({ pageCount: 2, nativeText: 'Invoice total', jpeg: new Uint8Array() });
    expect(child.postMessage).toHaveBeenLastCalledWith('render');
  });

  it('settles on a PDF renderer exit before extraction', async () => {
    const child = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
      postMessage: vi.fn(() => {
        child.emit('exit', 1);
      }),
    });
    fork.mockReturnValueOnce(child);
    await expect(preparePage(new Uint8Array([1]), 'application/pdf', 1, new AbortController().signal)).rejects.toThrow(
      'file-media-worker-exited',
    );
  });
  it('rejects unsupported input before it reaches a decoder', async () => {
    await expect(preparePage(new Uint8Array([1, 2, 3]), 'text/plain', 1, new AbortController().signal)).rejects.toThrow(
      'unsupported-media',
    );
  });

  it('rejects an invalid page before it reaches a decoder', async () => {
    await expect(preparePage(new Uint8Array([1, 2, 3]), 'image/png', 0, new AbortController().signal)).rejects.toThrow(
      'invalid-page',
    );
  });

  it('does not claim an unverified model is installed', () => {
    expect(VISION_RECIPE).toContain('nomic');
    expect(visionInstalled()).toBe(false);
  });

  it('refuses corrupt model bytes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'brief-vision-test-'));
    try {
      setVisionDirectory(directory);
      writeFileSync(join(directory, `${VISION_RECIPE}.onnx`), 'corrupt');
      expect(visionInstalled()).toBe(false);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it('honors cancellation before worker dispatch', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(preparePage(new Uint8Array([1, 2, 3]), 'image/png', 1, controller.signal)).rejects.toThrow();
  });
});
