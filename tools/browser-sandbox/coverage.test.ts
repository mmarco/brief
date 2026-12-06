import { expect, it, vi } from 'vitest';
import { createSandbox } from './sandbox';
import { createRuntime } from './runtime';
import { previewHandlers } from '../../src/renderer/preview/handlers';
import { screenHandlers } from '../../src/renderer/preview/data/screenExamples';
import type { RequestName } from '../../src/shared/web/ipc/contract';

it('uses sandbox data and state for interactive requests', () => {
  const { handlers } = createSandbox(createRuntime(null, '/', vi.fn()), 'darwin');
  const examples = { ...previewHandlers, ...screenHandlers };
  const inherited = (Object.keys(examples) as RequestName[]).filter((k) => examples[k] === handlers[k]);
  expect(inherited).toEqual([]);
});
