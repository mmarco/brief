import { expect, it, vi } from 'vitest';
import type { Db } from '../../db/index';
import type { ChatMessage } from '../../shared/web/chat';
import {
  createReactionWriterRegistry,
  overlayMessageDetails,
  withReactionAvailability,
  type LiveMessageDetail,
} from './reactionWriters';

// Value: protects=a reader page still loads when a source writer's canReact throws (each message gets
// helper-unavailable); fails_when=withReactionAvailability lets the writer's error escape the page read;
// why_new=group 4 re-review finding (a): canReact runs for every message of every reader page with no guard; seam=none
it('reads a page when a writer canReact throws: each message is helper-unavailable', () => {
  const registry = createReactionWriterRegistry({ announce: vi.fn() });
  registry.register({
    source: 'slack',
    dispatch: vi.fn(),
    canReact: () => {
      throw new Error('store busy');
    },
  });
  const db = {} as Db;
  const messages = ['a', 'b'].map((id) => ({
    id,
    detail: { source: 'slack', id: `slack:${id}` },
  })) as unknown as ChatMessage[];
  const overlay: LiveMessageDetail = (d) => withReactionAvailability(registry, db, d);
  const page = overlayMessageDetails(messages, overlay);
  expect(page.map((m) => (m.detail as { canReact?: unknown }).canReact)).toEqual([
    { ok: false, reason: 'helper-unavailable' },
    { ok: false, reason: 'helper-unavailable' },
  ]);
});
