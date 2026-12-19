import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanUpSpec } from '../e2e/helpers/specCleanup';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('spec cleanup', () => {
  it('fails a passing spec when its cleanup fails', async () => {
    await expect(
      cleanUpSpec(false, () => {
        throw Error('ENOTEMPTY');
      }),
    ).rejects.toThrow('ENOTEMPTY');
  });

  it("keeps a failing spec's own error: the cleanup failure is only reported", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      cleanUpSpec(true, () => {
        throw Error('ENOTEMPTY');
      }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ENOTEMPTY'));
  });

  it('stops at the first failed step, so an app that is still running keeps its profile', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const removed = vi.fn();
    await cleanUpSpec(
      true,
      async () => {
        throw Error('Isolated Brief process has not exited; preserving its profile');
      },
      removed,
    );
    expect(removed).not.toHaveBeenCalled();
  });
});
