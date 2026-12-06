/** Building the contract's reader forwards (refactoring-roadmap-2026-10 D11) when a declaration names no read. */
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { forwardHandlers } from './forward';

// The contract with forwards whose `read` names no reader read: a typo, and an object's inherited key.
const bogus = vi.hoisted(() => ({ channel: 'brief:scratchForward', read: 'listInspectedContnet' }));
vi.mock('../../shared/web/ipc/contract', async (original) => {
  const actual = await original<typeof import('../../shared/web/ipc/contract')>();
  return {
    ...actual,
    REQUESTS: { ...actual.REQUESTS, scratchForward: Object.assign(bogus, { args: z.tuple([]) }) },
  };
});

// Value: protects=a contract forward whose read is not in READS stops Brief at startup, naming the request and the read, instead of booting and answering every call with `unknown-read`; fails_when=forwardHandlers skips the READS check, or checks with `in` so an inherited key such as `constructor` passes; why_new=tests/ipcDeclaration.test.ts proves only the typecheck refusal, and electron-vite builds `npm run dev` without a typecheck; seam=none (vi.mock of the contract module)
it('refuses at build a forward whose read is not a reader read, an inherited object key included', () => {
  const deps = { need: () => undefined, reader: () => ({ read: () => Promise.resolve(null) }) as never };
  expect(() => forwardHandlers(deps)).toThrow(
    'IPC request scratchForward forwards to unknown read listInspectedContnet',
  );
  bogus.read = 'constructor';
  expect(() => forwardHandlers(deps)).toThrow('IPC request scratchForward forwards to unknown read constructor');
  // Named after a real read, the same declaration builds: the refusal is about the name alone.
  bogus.read = 'listInspectedContent';
  expect(Object.keys(forwardHandlers(deps))).toContain('scratchForward');
});
