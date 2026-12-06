/** The in-process tool host's slow-tool log (hot-read-probe-and-slow-read-log D3): name and duration only. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../db/index';
import { connectInProcess, SLOW_TOOL_MS, type BriefToolClient } from './inProcess';
import { fakeRetrieval, toolDeps } from './tools/testing';

let db: Db;
let client: BriefToolClient;
let clock: number;
let searchTakes: number;
const lines: string[] = [];
beforeEach(async () => {
  db = open(':memory:');
  clock = 0;
  searchTakes = 0;
  // A fake slow tool: the retrieval worker behind `search` advances the injected clock.
  const retrieval = fakeRetrieval(() => {
    clock += searchTakes;
    return { hits: [], modeRequested: 'hybrid', modeUsed: 'lexical', indexing: false };
  });
  client = await connectInProcess(
    toolDeps(db, retrieval),
    (line) => lines.push(line),
    () => clock,
  );
});
afterEach(async () => {
  await client.close();
  db.close();
  lines.length = 0;
});

it('logs a tool call over the threshold with its name and duration, never its arguments or result', async () => {
  searchTakes = 420;
  const result = await client.call('search', { query: 'quarterly offsite Lisbon' });
  expect(result.ok).toBe(true);
  expect(lines).toEqual(['[ask] tool search took 420 ms']);
  expect(lines.join('')).not.toMatch(/quarterly|Lisbon|hits/);
});

it('logs nothing for a call at or under the threshold', async () => {
  searchTakes = SLOW_TOOL_MS;
  expect((await client.call('search', { query: 'Lisbon' })).ok).toBe(true);
  expect((await client.call('brief_context', {})).ok).toBe(true);
  expect(lines).toEqual([]);
});

it('never echoes a name that is not one of the nine tools', async () => {
  searchTakes = 0;
  const realNow = clock;
  const slow = await connectInProcess(
    toolDeps(db),
    (line) => lines.push(line),
    (() => {
      let t = realNow;
      return () => (t += 200);
    })(),
  );
  try {
    const result = await slow.call('drop_table_secret', {});
    expect(result.ok).toBe(false);
    expect(lines).toEqual(['[ask] tool (unknown) took 200 ms']);
  } finally {
    await slow.close();
  }
});
