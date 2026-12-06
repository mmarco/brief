import { expect, it } from 'vitest';
import { currentReadLane, runWithReadLane } from './readContext';

it('isolates asynchronous foreground/background handlers and restores the default', async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const read = (lane: 'foreground' | 'background') =>
    runWithReadLane(lane, async () => {
      const before = currentReadLane();
      await gate;
      return [before, currentReadLane()];
    });
  const background = read('background');
  const foreground = read('foreground');
  expect(currentReadLane()).toBe('foreground');
  release();
  await expect(background).resolves.toEqual(['background', 'background']);
  await expect(foreground).resolves.toEqual(['foreground', 'foreground']);
});
