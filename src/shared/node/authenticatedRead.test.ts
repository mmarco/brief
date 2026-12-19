import { describe, expect, it } from 'vitest';
import { noteAuthenticatedRead, withAuthenticatedRead } from './authenticatedRead';

describe('authenticated source read evidence', () => {
  it('reports first, then at most once a minute while live reads continue', () => {
    const reads: number[] = [];
    withAuthenticatedRead(
      (at) => reads.push(at),
      () => {
        noteAuthenticatedRead(0);
        noteAuthenticatedRead(59_000);
        noteAuthenticatedRead(60_000);
        noteAuthenticatedRead(100_000);
        noteAuthenticatedRead(121_000);
      },
    );
    expect(reads).toEqual([0, 60_000, 121_000]);
  });

  it('reports completion only in the current run across an await', async () => {
    const reads: number[] = [];
    noteAuthenticatedRead(5);
    await withAuthenticatedRead(
      (at) => reads.push(at),
      async () => {
        await Promise.resolve();
        noteAuthenticatedRead(10);
      },
    );
    noteAuthenticatedRead(15);
    expect(reads).toEqual([10]);
  });

  it('keeps concurrent runs separate', async () => {
    const first: number[] = [];
    const second: number[] = [];
    await Promise.all([
      withAuthenticatedRead(
        (at) => first.push(at),
        async () => {
          await Promise.resolve();
          noteAuthenticatedRead(20);
        },
      ),
      withAuthenticatedRead(
        (at) => second.push(at),
        async () => {
          await Promise.resolve();
          noteAuthenticatedRead(30);
        },
      ),
    ]);
    expect(first).toEqual([20]);
    expect(second).toEqual([30]);
  });
});
