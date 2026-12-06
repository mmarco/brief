import type { Db } from '../index';
import { page, type ReaderReads } from '../readerReads';
import { getChat, listChats } from './chats';

/** Saved Ask views share the app reader lanes; branch mutations stay on main. */
export const askViewReads = {
  listChats: page((db: Db, args: { cursor: string | null }) => listChats(db, { ...args, limit: 50 })),
  getChat: page(getChat),
} satisfies ReaderReads;
