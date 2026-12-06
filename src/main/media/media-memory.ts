/** Native allocations live outside V8. Poll only owned job PIDs, never kill by name. */
import { execFile } from 'node:child_process';
import { MEDIA_POLICY } from './media-policy';
import { hostPath } from '../../shared/node/ownedProcess';
export type MemorySample = (pids: readonly number[]) => Promise<number | null>;

function sampleWindowsMemory(pids: readonly number[]): Promise<number | null> {
  return new Promise((resolve) => {
    if (pids.length > 64 || pids.some((pid) => !Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff)) {
      resolve(null);
      return;
    }
    let helper: string;
    try {
      helper = hostPath();
    } catch {
      resolve(null);
      return;
    }
    execFile(
      helper,
      ['--sample-memory', ...new Set(pids.map(String))],
      { timeout: 1000, maxBuffer: 128, windowsHide: true },
      (error, stdout) => {
        if (error || !/^\d+\r?\n$/.test(stdout)) {
          resolve(null);
          return;
        }
        const bytes = Number(stdout.trim());
        resolve(Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null);
      },
    );
  });
}
function samplePosixMemory(pids: readonly number[]): Promise<number | null> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-o', 'rss=', '-p', pids.join(',')], { timeout: 1000, maxBuffer: 4096 }, (error, stdout) => {
      const rows = stdout.trim().split(/\s+/).filter(Boolean).map(Number);
      resolve(
        rows.length && rows.every((value) => Number.isFinite(value) && value >= 0)
          ? rows.reduce((a, b) => a + b, 0) * 1024
          : error
            ? null
            : 0,
      );
    });
  });
}
export const sampleMediaMemory: MemorySample = (pids) => {
  if (!pids.length) return Promise.resolve(0);
  return process.platform === 'win32' ? sampleWindowsMemory(pids) : samplePosixMemory(pids);
};
export class MediaMemoryMonitor {
  private timer: ReturnType<typeof setInterval> | undefined;
  private sampling = false;
  peak = 0;
  samples = 0;
  constructor(
    private readonly pids: () => readonly number[],
    private readonly exceed: () => void,
    private readonly sample: MemorySample = sampleMediaMemory,
    private readonly limit: number = MEDIA_POLICY.memory,
  ) {}
  start(): void {
    this.timer = setInterval(() => {
      void this.poll();
    }, 250);
    this.timer.unref();
  }
  async poll(): Promise<void> {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const bytes = await this.sample(this.pids());
      if (bytes === null) return;
      this.samples++;
      this.peak = Math.max(this.peak, bytes);
      if (bytes > this.limit) this.exceed();
    } finally {
      this.sampling = false;
    }
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
