import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LATEST_SCHEMA_VERSION, LegacyProfileNotCleanedError, ProfileTooNewError } from '../db/index.js';
import { reportBootFailure } from './bootFailure.js';

function capture() {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      showErrorBox: (t: string, c: string) => calls.push(`dialog:${t}:${c}`),
      exit: (code: number) => calls.push(`exit:${code}`),
      log: () => undefined,
    },
  };
}

describe('reportBootFailure', () => {
  it('names both versions for a newer profile, then exits', () => {
    const { calls, deps } = capture();
    reportBootFailure(new ProfileTooNewError(LATEST_SCHEMA_VERSION + 1, LATEST_SCHEMA_VERSION), deps);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatch(/^dialog:This profile needs a newer Brief:/);
    expect(calls[0]).toContain(`schema ${LATEST_SCHEMA_VERSION + 1}`);
    expect(calls[0]).toContain(`up to ${LATEST_SCHEMA_VERSION}`);
    expect(calls[1]).toBe('exit:1');
  });

  it('names the legacy tables of an un-cleaned profile, then exits', () => {
    const { calls, deps } = capture();
    reportBootFailure(new LegacyProfileNotCleanedError(['content', 'briefs']), deps);
    expect(calls[0]).toMatch(/^dialog:This profile needs the retired legacy cleanup:.*content, briefs/);
    expect(calls[1]).toBe('exit:1');
  });

  it('reports any other boot error the same way', () => {
    const { calls, deps } = capture();
    reportBootFailure(new Error('boom'), deps);
    expect(calls).toEqual(['dialog:Brief could not start:boom', 'exit:1']);
  });
});

describe('boot order (main/index.ts)', () => {
  // Nothing may fork a worker or open a window before the profile is opened,
  // so a refused profile starts nothing. Source-level, because index.ts runs
  // Electron at import. The runtime owns the worker and projection internals;
  // index.ts owns the order in which those services start.
  const source = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
  const runtime = readFileSync(fileURLToPath(new URL('./runtime.ts', import.meta.url)), 'utf8');
  const bootstrap = source.slice(
    source.indexOf('async function bootstrap()'),
    source.indexOf('async function startBackfillAfterWindow()'),
  );
  it('bootstrap opens the database before any worker or projection starts', () => {
    // openProfileDb opens the database and applies the fresh-profile defaults (simplify-ai-provider-settings D7).
    const openAt = bootstrap.indexOf('runtime.setDb(openProfileDb(');
    expect(openAt).toBeGreaterThan(0);
    expect(bootstrap.indexOf('void runtime.priorities.start()'), 'priority matching').toBeGreaterThan(openAt);
    for (const [start, implementation] of [
      ['runtime.reader.create()', 'new ReaderClient('],
      ['await runtime.embeddings.boot()', 'sourceEmbeddings().boot('],
      ['runtime.retrieval.create()', 'new RetrievalClient('],
      ['runtime.projection.start()', 'scheduleContactProjection(0)'],
    ] as const) {
      expect(runtime, implementation).toContain(implementation);
      expect(bootstrap.indexOf(start), start).toBeGreaterThan(openAt);
    }
  });
  it('the window and backfill start only after bootstrap succeeded', () => {
    const ready = source.slice(source.indexOf('app.whenReady().then('));
    const boot = ready.indexOf('await bootstrap();');
    expect(boot).toBeGreaterThan(0);
    expect(ready.indexOf('mainWindow.open();')).toBeGreaterThan(boot);
    expect(ready.indexOf('reportBootFailure(')).toBeGreaterThan(boot);
    expect(ready.indexOf('startBackfillAfterWindow()')).toBeGreaterThan(ready.indexOf('reportBootFailure('));
  });
});
