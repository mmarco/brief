import type { ChatLocalChange, ChatReadJob } from '../../shared/web/chat';
import type { SendEvent } from './events';

export type ChatLocalAnnouncer = (
  kind: ChatLocalChange['kind'],
  accountIds?: string[],
  readJob?: ChatReadJob,
  fileProgress?: ChatLocalChange['fileProgress'],
) => void;
export function createChatLocalAnnouncer(send: SendEvent): ChatLocalAnnouncer {
  let sequence = 0;
  return (kind, accountIds = [], readJob, fileProgress) => {
    send('onChatLocalChanged', {
      sequence: ++sequence,
      kind,
      accountIds,
      ...(readJob ? { readJob } : {}),
      ...(fileProgress ? { fileProgress } : {}),
    });
  };
}
