import { z } from 'zod';
import {
  KNOWLEDGE_AVAILABILITIES,
  KNOWLEDGE_FILE_ACTIONS,
  KNOWLEDGE_FILE_TYPES,
  KNOWLEDGE_SORTS,
  KNOWLEDGE_LAYOUTS,
  KNOWLEDGE_SORT_DIRECTIONS,
  KNOWLEDGE_VIEWS,
} from '../knowledge';
import { INSPECTION_SOURCES } from '../sourceInspection';
import { INBOX_SCHEMA } from './inboxSchema';

const id = z.string().min(1).max(4096);
const attachment = z.object({ kind: z.literal('attachment'), recordId: id, attachmentId: id }).strict();
const note = z.object({ kind: z.literal('note'), recordId: id }).strict();
const drive = z.object({ kind: z.literal('drive'), recordId: id }).strict();
const added = z.object({ kind: z.literal('added'), id: z.string().uuid() }).strict();
const chat = INBOX_SCHEMA.chatHistory.shape;
const email = INBOX_SCHEMA.emailHistory.shape;

export const KNOWLEDGE_SCHEMA = {
  attachment,
  added,
  key: z.discriminatedUnion('kind', [attachment, note, drive, added]),
  detail: z.discriminatedUnion('kind', [note, drive]),
  file: z.discriminatedUnion('kind', [attachment, added]),
  fileAction: z.enum(KNOWLEDGE_FILE_ACTIONS),
  lease: z.string().uuid(),
  bounds: z
    .object({
      x: z.number().int().min(-32768).max(32768),
      y: z.number().int().min(-32768).max(32768),
      width: z.number().int().min(1).max(32768),
      height: z.number().int().min(1).max(32768),
    })
    .strict(),
  position: z
    .object({
      page: z.number().int().min(1).max(1000000),
      scale: z.union([z.number().min(0.1).max(10), z.enum(['page-width', 'page-fit', 'auto', 'page-actual'])]),
      offset: z.number().min(0).max(1),
    })
    .strict(),
  selection: z.object({ recordId: id, conversation: INBOX_SCHEMA.conversation }).strict(),
  chat: z
    .object({
      limit: chat.limit,
      cursor: chat.cursor,
      direction: chat.direction,
      aroundId: chat.aroundId,
      parentId: chat.parentId,
      ids: chat.ids,
    })
    .strict(),
  email: z.object({ limit: email.limit, cursor: email.cursor, direction: email.direction, ids: email.ids }).strict(),
  list: z
    .object({
      view: z.enum(KNOWLEDGE_VIEWS),
      sort: z.enum(KNOWLEDGE_SORTS),
      sortDirection: z.enum(KNOWLEDGE_SORT_DIRECTIONS).optional(),
      layout: z.enum(KNOWLEDGE_LAYOUTS).optional(),
      groupKey: z.string().max(16384).optional(),
      selectedKey: z.discriminatedUnion('kind', [attachment, note, drive, added]).optional(),
      source: z.enum([...INSPECTION_SOURCES, 'added']).optional(),
      accountId: id.optional(),
      starred: z.boolean().optional(),
      fileType: z.enum(KNOWLEDGE_FILE_TYPES).optional(),
      from: z.string().max(300).optional(),
      since: z.number().int().optional(),
      until: z.number().int().optional(),
      availability: z.enum(KNOWLEDGE_AVAILABILITIES).optional(),
      q: z.string().max(300).optional(),
      cursor: z.string().max(16384).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    })
    .strict(),
};
