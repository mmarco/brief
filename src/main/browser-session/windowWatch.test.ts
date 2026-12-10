import { describe, expect, it } from 'vitest';
import { createWindowWatch, windowCountScript } from './windowWatch';

/** A watch whose reads the test answers and whose interval the test ticks by hand. */
function setup(counts: Array<number | null>) {
  let tick: (() => void) | null = null;
  let cleared = false;
  const watch = createWindowWatch({
    count: async () => (counts.length > 0 ? counts.shift()! : 0),
    setInterval: (fn) => ((tick = fn), 1),
    clearInterval: () => void (cleared = true),
  });
  const step = async (): Promise<void> => {
    tick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { watch, step, cleared: () => cleared };
}

describe('createWindowWatch', () => {
  it('ends the session when the window had been open and then is gone on 2 reads', async () => {
    // add-browser-session-sources D3: on macOS Chrome stays open after its last window closed.
    const { watch, step, cleared } = setup([0, 1, 1, 0, 0]);
    let closed = 0;
    watch(42, () => void (closed += 1));
    for (let i = 0; i < 4; i++) await step();
    expect(closed).toBe(0);
    await step();
    expect(closed).toBe(1);
    expect(cleared()).toBe(true);
    await step();
    expect(closed).toBe(1);
  });

  it('does not end a session whose window never opened, nor on a read that failed', async () => {
    const { watch, step } = setup([0, 0, 0, 1, null, 0, null, 1, 0]);
    let closed = 0;
    watch(42, () => void (closed += 1));
    for (let i = 0; i < 9; i++) await step();
    expect(closed).toBe(0);
  });

  it('stops reading when the caller stops the watch', async () => {
    const { watch, step, cleared } = setup([1, 0, 0]);
    let closed = 0;
    const stop = watch(42, () => void (closed += 1));
    await step();
    stop();
    await step();
    await step();
    expect(closed).toBe(0);
    expect(cleared()).toBe(true);
  });

  it('reads only the owner, layer and size of the windows of 1 process, and no title', () => {
    const script = windowCountScript(4242);
    expect(script).toContain('const pid = 4242;');
    expect(script).toContain('kCGWindowOwnerPID');
    expect(script).not.toContain('kCGWindowName');
  });
});
