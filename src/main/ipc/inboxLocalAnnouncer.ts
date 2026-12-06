import type { ChatReadJob } from '../../shared/web/chat';
import type { InboxLocalChange } from '../../shared/web/inboxConversations';
import type { SendEvent } from './events';

/**
 * One Inbox-local change event, with one sequence for every main module that announces one (the Inbox domain and
 * exact-message stars): the window drops a change whose sequence is not newer than the last it saw.
 */
export type InboxLocalAnnouncer = (
  kind: InboxLocalChange['kind'],
  accountIds?: string[],
  readJob?: ChatReadJob,
) => void;
export function createInboxLocalAnnouncer(send: SendEvent): InboxLocalAnnouncer {
  let sequence = 0;
  return (kind, accountIds = [], readJob) => {
    send('onInboxLocalChanged', { sequence: ++sequence, kind, accountIds, ...(readJob ? { readJob } : {}) });
  };
}
