import type { Db } from '../index';
import type { InboxDetailResult } from '../../shared/web/sourceInspection';
import { inspectContent } from '../source/sourceInspection';
import { isInboxRecord } from './inboxMembership';
import { isPrioritizedInboxRecord } from './inboxAttention';

/** Pure snapshot read; file verification and its final recheck remain in main. */
export function inspectInboxContent(
  db: Db,
  id: string,
  mode: 'standard' | 'prioritized' = 'standard',
): InboxDetailResult {
  const detail = inspectContent(db, id);
  if (!detail) return { state: 'missing' };
  const eligible = mode === 'prioritized' ? isPrioritizedInboxRecord : isInboxRecord;
  return eligible(db, id) ? { state: 'available', detail } : { state: 'outside', contentAvailable: true };
}
