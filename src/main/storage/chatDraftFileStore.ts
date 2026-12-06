/** Native chooser ownership. Only stored draft/file IDs enter or leave renderer actions. */
import { basename } from 'node:path';
import type { Db } from '../../db/index';
import { chatDraftRow } from '../../db/chat/chatDrafts';
import { CHAT_DRAFT_FILE_LIMIT } from '../../shared/web/chat';
import { requireChatAccount } from '../../db/chat/chatLocalState';
import {
  draftFileRow,
  failDraftFile,
  removeDraftFile,
  requireDraftFile,
  stageDraftFileIntents,
} from '../../db/chat/chatDraftFiles';
import { openSelectedSourceFile } from './sourceFileSafety';
import type { BackfillClient } from '../workers/backfill-client';
import type { DraftFileProgress } from '../workers/chatDraftFileWorker';
export interface ChatDraftFileStore {
  add(draftId: string, choose: () => Promise<string[]>): Promise<void>;
  remove(fileId: string): Promise<void>;
  reveal(fileId: string): Promise<void>;
  cleanup(accountId?: string): Promise<void>;
}
export function createChatDraftFileStore(deps: {
  db: () => Db;
  root: () => string;
  worker: () => Pick<BackfillClient, 'chatDraftFiles'>;
  reveal: (path: string) => void;
  changed: (accountId: string, progress?: DraftFileProgress) => void;
  now?: () => number;
}): ChatDraftFileStore {
  const now = deps.now ?? Date.now;
  const valid = (id: string) => {
    const row = chatDraftRow(deps.db(), id);
    if (!row) throw new Error('chat-draft-missing');
    requireChatAccount(deps.db(), row.source, row.account_id);
    return row;
  };
  const cleanup = async (accountId?: string): Promise<void> => {
    await deps.worker().chatDraftFiles({ action: 'cleanup', ...(accountId ? { accountId } : {}) }, deps.root());
  };
  return {
    async add(id, choose) {
      const draft = valid(id),
        paths = await choose();
      if (!paths.length) return;
      if (paths.length > CHAT_DRAFT_FILE_LIMIT) throw new Error('chat-draft-file-limit');
      const current = valid(id);
      if (current.generation !== draft.generation) throw new Error('chat-file-stale');
      const selected: Array<{
        path: string;
        identity: import('./sourceFileSafety').SourceFileIdentity;
        filename: string;
        bytes: number;
      }> = [];
      for (const path of paths) {
        const opened = await openSelectedSourceFile(path);
        await opened.file.close();
        selected.push({ path, identity: opened.identity, filename: basename(path), bytes: opened.identity.size });
      }
      valid(id);
      const rows = stageDraftFileIntents(deps.db(), id, selected, now());
      deps.changed(draft.account_id);
      void deps
        .worker()
        .chatDraftFiles(
          {
            action: 'copy',
            selections: rows.map((row, i) => ({
              fileId: row.id,
              path: selected[i]!.path,
              identity: selected[i]!.identity,
            })),
          },
          deps.root(),
          (p) => deps.changed(p.accountId, p),
        )
        .catch(async () => {
          for (const row of rows) {
            const live = draftFileRow(deps.db(), row.id);
            if (live && live.state !== 'ready') failDraftFile(deps.db(), live, 'chat-file-copy-interrupted');
          }
          deps.changed(draft.account_id);
          await cleanup(draft.account_id).catch(() => {});
        })
        .catch(() => {});
    },
    async remove(id) {
      const account = removeDraftFile(deps.db(), id, now());
      deps.changed(account);
      await cleanup(account);
    },
    async reveal(id) {
      const row = requireDraftFile(deps.db(), id);
      try {
        const result = await deps.worker().chatDraftFiles({ action: 'verify', fileId: id }, deps.root());
        requireDraftFile(deps.db(), id);
        if (!result.path) throw new Error('chat-file-missing');
        deps.reveal(result.path);
      } finally {
        deps.changed(row.account_id);
      }
    },
    cleanup,
  };
}
