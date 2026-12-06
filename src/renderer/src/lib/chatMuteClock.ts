/** One injected clock for time-derived mute display, including suspend/resume. */
export interface MuteClockPort {
  now(): number;
  set(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
  clear(timer: ReturnType<typeof setTimeout>): void;
}
const clock: MuteClockPort = {
  now: () => Date.now(),
  set: (callback, delay) => setTimeout(callback, delay),
  clear: (timer) => clearTimeout(timer),
};
export class ChatMuteClock {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  constructor(
    private next: (now: number) => number | null,
    private changed: () => void,
    private port = clock,
  ) {}
  schedule = (): void => {
    if (this.timer !== null) this.port.clear(this.timer);
    this.timer = null;
    if (this.stopped) return;
    const now = this.port.now(),
      next = this.next(now);
    if (next !== null)
      this.timer = this.port.set(
        () => {
          this.timer = null;
          this.changed();
          this.schedule();
        },
        Math.max(1, Math.min(next - now, 2_147_483_647)),
      );
  };
  resume = (): void => {
    if (this.stopped) return;
    this.changed();
    this.schedule();
  };
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.port.clear(this.timer);
    this.timer = null;
  }
}
