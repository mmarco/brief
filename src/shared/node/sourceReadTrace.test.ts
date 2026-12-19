import { expect, it } from 'vitest';
import { BrowserNeedsUpdateError } from './browser-session/errors';
import { runWithSourceReadTrace, traceReadClient } from './sourceReadTrace';

it('records the validated reader method independently for each run, including valid empty reads', async () => {
  const wrapped = traceReadClient('gmail', {
    async list() {
      return [];
    },
    async detail() {
      throw new BrowserNeedsUpdateError('gmail.detail');
    },
    async identity() {
      throw new BrowserNeedsUpdateError('identity', 'account');
    },
  });
  const list = new Set<string>(),
    detail = new Set<string>();
  await Promise.all([
    runWithSourceReadTrace(list, () => wrapped.list()),
    runWithSourceReadTrace(detail, async () => {
      await expect(wrapped.detail()).rejects.toMatchObject({ recoveryOperation: 'gmail.detail' });
      await expect(wrapped.identity()).rejects.toMatchObject({ code: 'needs-update' });
    }),
  ]);
  expect([...list]).toEqual(['gmail.list']);
  expect([...detail]).toEqual([]);
});
