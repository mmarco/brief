import { expect, it, vi } from 'vitest';
import { generateRowSummaries, validateRowSummaries } from './priorityRowSummaries';

it('accepts only unique requested IDs with bounded single-line output', () => {
  const json = JSON.stringify([
    { id: '0', summary: 'Keep Thursday free.' },
    { id: '1', summary: 'a' },
    { id: '1', summary: 'b' },
    { id: '2', summary: 'many\nlines' },
    { id: '3', summary: 'x'.repeat(121) },
    { id: '4', summary: '  ' },
    { id: 'other', summary: 'Unexpected.' },
  ]);
  expect([...validateRowSummaries(json, 6)]).toEqual([[0, { summary: 'Keep Thursday free.' }]]);
  expect(validateRowSummaries('not json', 1).size).toBe(0);
});

it('uses opaque batch IDs, the selected model and no tools', async () => {
  const step = vi.fn(async function* () {
    yield { type: 'text', text: '[{"id":"0","summary":"Send the estimate."}]' } as const;
    yield { type: 'done', finish: 'stop' } as const;
  });
  expect(await generateRowSummaries(['Original request'], 'selected', step, new AbortController().signal)).toEqual(
    new Map([[0, { summary: 'Send the estimate.' }]]),
  );
  expect(step).toHaveBeenCalledWith(
    'selected',
    expect.any(String),
    [{ role: 'user', content: JSON.stringify([{ id: '0', body: 'Original request' }]) }],
    [],
    'none',
    expect.anything(),
  );
});

it('returns both complete versions and salvages the valid version of a partial response', () => {
  const rows = [
    { id: '0', summary: 'Move the launch review to Thursday morning.', compact: 'Move review to Thursday.' },
    { id: '1', summary: 'Meet Thursday…', compact: 'Meet Thursday.' },
    { id: '2', summary: 'Approve by noon.', compact: 'x'.repeat(45) },
    { id: '3', summary: 'incomplete...', compact: 'incomplete…' },
  ];
  expect([...validateRowSummaries(JSON.stringify(rows), rows.length)]).toEqual([
    [0, { summary: rows[0]!.summary, compact: rows[0]!.compact }],
    [1, { summary: 'Meet Thursday.' }],
    [2, { summary: 'Approve by noon.' }],
  ]);
});
