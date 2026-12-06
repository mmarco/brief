import { expect, it } from 'vitest';
import { MediaMemoryMonitor } from './media-memory';
it('terminates over-budget native memory without treating unavailable metrics as zero evidence', async () => {
  let stopped = 0;
  let bytes: number | null = null;
  const monitor = new MediaMemoryMonitor(
    () => [12, 34],
    () => stopped++,
    async (pids) => {
      expect(pids).toEqual([12, 34]);
      return bytes;
    },
    1024,
  );
  await monitor.poll();
  expect(monitor.samples).toBe(0);
  bytes = 900;
  await monitor.poll();
  expect(monitor.peak).toBe(900);
  expect(stopped).toBe(0);
  bytes = 1200;
  await monitor.poll();
  expect(stopped).toBe(1);
  expect(monitor.peak).toBe(1200);
  monitor.stop();
});
