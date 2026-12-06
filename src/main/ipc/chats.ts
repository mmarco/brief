/**
 * Chats IPC — the saved side of Ask (D43, D49, D50, D51).
 *
 *   renderer                      main
 *   ────────                      ────
 *   listChats(cursor)        ──▶  one page, newest first          (sidebar)
 *   getChat(id)              ──▶  head branch + its sources
 *   switchBranch             ──▶  move to a sibling branch
 *   deleteChat              ──▶  aborts a running answer first
 *                            ◀──  brief:chats-changed {seq}       (reload the list)
 *
 * Every handler is a thin wrapper over src/db/ask/chats.ts, which owns the SQL.
 * This module owns two things the DB layer must not know about: telling every
 * window the list changed, and asking the Ask service to stop a stream before
 * its rows go.
 *
 * Disconnect and Clear index deliberately leave these tables alone (D50), so
 * nothing here participates in a wipe.
 */

import type { BrowserWindow } from 'electron';
import { createEventSender } from './events.js';
import type { DomainHandlers } from './registry.js';
import type { Db } from '../../db/index.js';
import type { ReaderPort } from '../workers/reader-protocol';
import { deleteChat, getChat, setChatHead, siblingBranchHead, sweepInterruptedChats } from '../../db/ask/chats.js';
import { clearLaunchLocationNaming } from '../../db/launchLocation.js';
import type { ChatView } from '../../shared/web/types.js';

/** Sidebar rows per page. The list pages on scroll (ChatsColumn). */
export const CHATS_PAGE_SIZE = 50;

export interface ChatsIpcDeps {
  /** Absent until the database is open; every handler refuses before that. */
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  /** Every live window, for the list-changed broadcast. */
  windows: () => BrowserWindow[];
  /**
   * Abort a running answer in this chat, if any, before its rows are deleted.
   * Provided by the Ask service (src/main/ipc/ask.ts).
   */
  abortChat: (chatId: string) => void;
}

/**
 * Tell every window the chat list changed.
 *
 * Seq-stamped like every other main-to-renderer event: a late message must
 * never undo a newer one (the lesson from qmdModels.ts).
 */
export function createChatsBroadcast(windows: () => BrowserWindow[]): () => void {
  let seq = 0;
  const send = createEventSender(windows);
  // A window torn down mid-send must not take the caller's work with it (events.ts).
  return () => send('onChatsChanged', { seq: ++seq });
}

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type ChatsRequest = keyof ReturnType<typeof createChatsIpc>['handlers'];

export function createChatsIpc(deps: ChatsIpcDeps) {
  const announceChatsChanged = createChatsBroadcast(deps.windows);
  const need = (): Db => {
    const db = deps.db();
    if (db === null || db === undefined) throw new Error('DB not open');
    return db;
  };

  /** The branch switcher: move to the previous or next sibling of a message, landing on that branch's end. */

  const handlers = {
    listChats: (_e, args: { cursor: string | null }) => {
      need();
      return deps.reader().read('listChats', args);
    },
    getChat: (_e, chatId: string) => {
      need();
      return deps.reader().read('getChat', chatId);
    },
    switchBranch: (_e, args: { chatId: string; messageId: string; delta: -1 | 1 }): ChatView | null => {
      const db = need();
      if (args.delta !== -1 && args.delta !== 1) throw new Error('invalid-branch-delta');
      const head = siblingBranchHead(db, args.messageId, args.delta);
      if (head !== null) {
        setChatHead(db, args.chatId, head);
        announceChatsChanged();
      }
      return getChat(db, args.chatId);
    },
    deleteChat: (_e, chatId: string): void => {
      // Abort first: a stream that outlived its rows would write into nothing.
      const db = need();
      deps.abortChat(chatId);
      clearLaunchLocationNaming(db, { chatId });
      deleteChat(db, chatId);
      announceChatsChanged();
    },
  } satisfies DomainHandlers;

  return { handlers, announceChatsChanged };
}

/**
 * Boot: an answer that was streaming when the app stopped is interrupted, not
 * still running. Called once, before any window opens (§4.4 lifecycle).
 */
export function sweepChatsAtBoot(db: Db): void {
  const swept = sweepInterruptedChats(db);
  if (swept > 0) console.log(`[chats] marked ${swept} interrupted answer(s) from the last run`);
}
