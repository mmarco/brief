import type { Db } from '../../db';
import { knowledgeItem } from '../../db/knowledge/knowledgeReads';
import type { KnowledgeAttachmentKey } from '../../shared/web/knowledge';
import { sourceCapabilities } from '../platform/capabilities';

/** User activation owns just this request. Source workers still own and publish file transfers. */
export function createKnowledgeAttachmentActivation<Extra extends unknown[]>(
  db: () => Db | undefined,
  request: (attachmentId: string, action: 'fetch' | 'retry', ...extra: Extra) => Promise<void>,
  platform: string = process.platform,
) {
  const profiles = new WeakMap<Db, Set<string>>();
  return async (key: KnowledgeAttachmentKey, ...extra: Extra): Promise<boolean> => {
    const live = db();
    if (!live) throw new Error('knowledge-unavailable');
    const item = knowledgeItem(live, key);
    if (!item?.activation) return false;
    if (
      (item.source === 'apple-mail' || item.source === 'imessage') &&
      !sourceCapabilities(platform).sources.includes(item.source)
    )
      return false;
    const token = JSON.stringify([key.recordId, key.attachmentId, item.fingerprint]);
    const requested = profiles.get(live) ?? new Set<string>();
    if (requested.has(token)) return false;
    profiles.set(live, requested);
    requested.add(token);
    try {
      await request(key.attachmentId, item.activation, ...extra);
      return true;
    } finally {
      requested.delete(token);
    }
  };
}
