/**
 * The Brief MCP server (openspec mcp-tool-ask): nine read-only tools over
 * the user's live source records, threads and Contacts (broaden-ask-tools
 * added list_threads and count_records).
 *
 *   loop backends ──▶ in-process SDK client (src/mcp/inProcess.ts) ──┐
 *   later: Codex / outside clients ──▶ loopback HTTP / stdio ───────┤
 *                                                                   ▼
 *                              McpServer 'brief' ──▶ src/mcp/tools/* (pure handlers)
 *
 * Every result carries the model-visible JSON as text (and the same object as
 * structuredContent), and, in `_meta['brief/sent']`, the records whose text it
 * holds, for Ask to freeze as saved copies. A handler failure becomes an
 * error result; the log line names the tool and error, never record text.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { SOURCE_KINDS } from '../source/contract';
import { RAG_K_MAX, RAG_QUERY_MAX_CODEPOINTS, MEDIA_KINDS, RAG_ROLES } from '../shared/web/ragSearch';
import { LIST_RECORDS_MAX } from '../db/recordListing';
import { briefContext, CONTEXT_DESCRIPTION } from './tools/context';
import { search, SEARCH_DESCRIPTION } from './tools/search';
import { getRecords, GET_RECORD_DESCRIPTION, GET_RECORD_MAX_IDS, GET_FILE_MAX_PAGES } from './tools/getRecord';
import { listRecordsTool, LIST_RECORDS_DESCRIPTION } from './tools/listRecords';
import { findPeopleTool, getContactTool, FIND_PEOPLE_DESCRIPTION, GET_CONTACT_DESCRIPTION } from './tools/people';
import { calendarRange, CALENDAR_RANGE_DESCRIPTION } from './tools/calendarRange';
import { listThreadsTool, LIST_THREADS_DESCRIPTION } from './tools/threads';
import { countRecordsTool, COUNT_RECORDS_DESCRIPTION } from './tools/counts';
import { LIST_THREADS_MAX, THREAD_SOURCES } from '../db/threadListing';
import { COUNT_GROUP_BY, COUNT_GROUPS_MAX } from '../db/recordCounts';
import type { SegmentOwners, SentRecord, ToolDeps, ToolOutcome } from './tools/types';
import type { SentFile } from './tools/files';
import { withoutNulls } from './tools/scope';

export const BRIEF_SERVER_NAME = 'brief';
export const BRIEF_TOOL_NAMES = [
  'brief_context',
  'search',
  'get_record',
  'list_records',
  'list_threads',
  'count_records',
  'find_people',
  'get_contact',
  'calendar_range',
] as const;
export type BriefToolName = (typeof BRIEF_TOOL_NAMES)[number];
/** Where a result lists the records whose text it carries. */
export const SENT_META_KEY = 'brief/sent';
export const FILES_META_KEY = 'brief/files';
/** Where a result lists its record-derived values and the records each came from (never model-visible text). */
export const OWNERS_META_KEY = 'brief/owners';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const sources = z
  .array(z.enum(SOURCE_KINDS))
  .min(1)
  .nullish()
  .describe(
    "Constrain candidates to these eligible source kinds before ranking or listing (obsidian is the user's own notes; google-drive is imported metadata, plus text from explicit reads; slack is Slack messages, its profile cards only beside a card source, and a profile alone does not establish message history). Retained records of disconnected accounts remain readable.",
  );
const threadId = (what: string) =>
  z
    .string()
    .max(40)
    .nullish()
    .describe(`${what}: a threadId from list_threads or from a record. Leave it out otherwise.`);
// The attention filters and a Slack reply chain (add-ask-attention-filters): list_records and count_records only.
const replyThreadId = (what: string) =>
  z
    .string()
    .max(40)
    .nullish()
    .describe(
      `${what}: the replyThreadId of a Slack record from search, list_records or get_record (a thread parent and its replies). Leave it out otherwise.`,
    );
const inbox = z
  .boolean()
  .nullish()
  .describe(
    "true: only items in Brief's Standard Inbox, independent of attention preferences; this does not read the Prioritized Needs your attention bucket (received mail in the Inbox, incoming chats, Slack DMs, mentions, VIPs and followed threads); sources without an Inbox match nothing; current records only, never records retained Deleted at source. Leave it out otherwise.",
  );
const unread = z
  .boolean()
  .nullish()
  .describe(
    "true: only Standard Inbox items Brief shows as unread; unread does not establish urgency or a reply obligation and does not verify Prioritized attention (implies inbox; the user's own read or unread choice in Brief wins over the provider). Nothing is marked read. unread covers only the last 30 days. Tell the user about this limit. Use from/to to narrow the period. Leave it out otherwise.",
  );
const mentionsMe = z
  .boolean()
  .nullish()
  .describe(
    'true: only records that mention the user directly, as the source reports it: Slack @mentions of the user (in muted channels too; @here, @channel and @everyone do not count). Other sources report no mentions and match nothing. Leave it out otherwise.',
  );
const files = z
  .boolean()
  .nullish()
  .describe(
    'true: report indexed file and page coverage separately from record counts. Unknown, skipped or partial pages limit absence claims. Leave it out otherwise.',
  );
const bound = (edge: string) =>
  z
    .string()
    .max(40)
    .nullish()
    .describe(
      `${edge} (ISO 8601 date or date-time; a date alone means local midnight in the Mac's time zone). An all-day calendar event matches by its start date.`,
    );

export function toCallToolResult(outcome: ToolOutcome): CallToolResult {
  if (!outcome.ok) return { isError: true, content: [{ type: 'text', text: outcome.error }] };
  return {
    content: [{ type: 'text', text: JSON.stringify(outcome.data) }],
    structuredContent: outcome.data,
    _meta: {
      [SENT_META_KEY]: outcome.sent,
      [FILES_META_KEY]: outcome.files ?? [],
      [OWNERS_META_KEY]: outcome.owners ?? [],
    },
  };
}

/** The record-derived values a result reports, with the records each came from (empty when it names none). */
export function segmentOwners(result: { _meta?: Record<string, unknown> | undefined }): SegmentOwners[] {
  const owners = result._meta?.[OWNERS_META_KEY];
  return Array.isArray(owners) ? (owners as SegmentOwners[]) : [];
}

/** The records a result says it sent (empty for errors or other servers' results). */
export function sentRecords(result: { _meta?: Record<string, unknown> | undefined }): SentRecord[] {
  const sent = result._meta?.[SENT_META_KEY];
  return Array.isArray(sent) ? (sent as SentRecord[]) : [];
}

export function sentFiles(result: { _meta?: Record<string, unknown> | undefined }): SentFile[] {
  const files = result._meta?.[FILES_META_KEY];
  return Array.isArray(files) ? (files as SentFile[]) : [];
}

export function createBriefMcpServer(
  deps: ToolDeps,
  log: (line: string) => void = (line) => console.warn(line),
): McpServer {
  const server = new McpServer({ name: BRIEF_SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} } });
  const run = async (tool: BriefToolName, work: () => Promise<ToolOutcome>): Promise<CallToolResult> => {
    try {
      return toCallToolResult(await work());
    } catch (err) {
      log(`[mcp] ${tool} failed: ${err instanceof Error ? err.name : 'Error'}`);
      return toCallToolResult({
        ok: false,
        error: `${tool} failed unexpectedly. Use another tool, or answer with what you have.`,
      });
    }
  };

  server.registerTool(
    'brief_context',
    { description: CONTEXT_DESCRIPTION, inputSchema: {}, annotations: READ_ONLY },
    async () => run('brief_context', () => briefContext(deps)),
  );

  server.registerTool(
    'search',
    {
      description: SEARCH_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        query: z
          .string()
          .min(1)
          .refine(
            (q) => Array.from(q).length <= RAG_QUERY_MAX_CODEPOINTS,
            `at most ${RAG_QUERY_MAX_CODEPOINTS} characters`,
          )
          .describe(
            'Words to search for, or a name, email address, phone number or reference as written. Not * and not filter syntax: pass sources, dates, contactId, role and mediaKind as their own arguments.',
          ),
        k: z
          .number()
          .int()
          .min(1)
          .max(RAG_K_MAX)
          .nullish()
          .describe(
            `How many eligible records to return (records retained Deleted at source are included, labelled; records deleted from Brief never are), 1–${RAG_K_MAX} (default 8).`,
          ),
        sources,
        from: bound('Earliest record time, inclusive'),
        to: bound('Latest record time, exclusive'),
        contactId: z
          .string()
          .max(200)
          .nullish()
          .describe(
            'Constrain records to this Contact ID from find_people; a matching name alone does not select a Contact. Leave it out unless the question is about one person.',
          ),
        role: z
          .enum(RAG_ROLES)
          .nullish()
          .describe(
            'Constrain the explicit Contact to this role, or without a contactId the group or relationship party; requires contactId, group or relationship.',
          ),
        group: z
          .string()
          .max(2000)
          .nullish()
          .describe(
            'Only records with a party in this Brief or imported Contact Group. Use its scopeName from brief_context; a bare name shared by sources is ambiguous and returns qualified choices. Leave it out otherwise.',
          ),
        relationship: z
          .string()
          .max(40)
          .nullish()
          .describe(
            'Only records with a party who is this to the user ("manager", "sister", "partner"), as the user set it. Leave it out unless the question names a relationship.',
          ),
        threadId: threadId('Constrain to one mail thread, chat or Slack conversation'),
        people: z
          .boolean()
          .nullish()
          .describe(
            "false for a topic search: return the engine's records only, without matching Contacts or adding their newest records. Default true, for questions that name a person.",
          ),
        mediaKind: z
          .enum(MEDIA_KINDS)
          .nullish()
          .describe(
            'Constrain to source-reported attachment kind; image excludes stickers and videos and does not inspect pixels. Leave it out unless the question is about attachments.',
          ),
      },
    },
    async (args, extra) => run('search', () => search(deps, withoutNulls(args), extra.signal)),
  );

  server.registerTool(
    'get_record',
    {
      description: GET_RECORD_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        ids: z
          .array(z.string().min(1).max(1024))
          .min(1)
          .max(GET_RECORD_MAX_IDS)
          .optional()
          .describe(
            `Every record id to read, 1–${GET_RECORD_MAX_IDS}, from search, list_records or a resolved Obsidian link. A record whose source has deleted it since still comes back, labelled Deleted at source; one deleted from Brief comes back under notFound.`,
          ),
        read_files: z
          .boolean()
          .nullish()
          .describe(
            "true: first fetch the current text of each Google Drive id from Google (read-only) and store it as that file's evidence; the text is sent to this backend. Only when the user asks to read a Drive file or asks what it says. Other sources are unaffected. Leave it out otherwise.",
          ),
        file: z
          .object({
            id: z.string().min(1).max(1024),
            revision: z.string().min(1).max(1024),
            page: z.number().int().min(1).optional(),
            limit: z.number().int().min(1).max(GET_FILE_MAX_PAGES).optional(),
          })
          .optional()
          .describe(
            'Read one exact file revision from search. page starts at 1; limit reads at most five adjacent pages. Use nextPage to continue. Leave ids and read_files out.',
          ),
      },
    },
    async (args, extra) => run('get_record', () => getRecords(deps, args, extra.signal)),
  );

  server.registerTool(
    'list_records',
    {
      description: LIST_RECORDS_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        files,
        sources,
        from: bound('Earliest record time, inclusive'),
        to: bound('Latest record time, exclusive'),
        contactId: z
          .string()
          .max(200)
          .nullish()
          .describe(
            'Only eligible indexed records this Contact took part in (ID from find_people). Leave it out unless the question is about one person.',
          ),
        role: z
          .enum(RAG_ROLES)
          .nullish()
          .describe(
            "The Contact's role, or without a contactId the group or relationship party's; default any; first page requires contactId, group or relationship.",
          ),
        group: z
          .string()
          .max(2000)
          .nullish()
          .describe(
            'Only records with a party in this Brief or imported Contact Group. Use its scopeName from brief_context; a bare name shared by sources is ambiguous and returns qualified choices. Leave it out otherwise.',
          ),
        relationship: z
          .string()
          .max(40)
          .nullish()
          .describe(
            'Only records with a party who is this to the user ("manager", "sister", "partner"), as the user set it. Leave it out unless the question names a relationship.',
          ),
        threadId: threadId("Only this mail thread's, chat's or Slack conversation's records, newest first"),
        mediaKind: z
          .enum(MEDIA_KINDS)
          .nullish()
          .describe(
            'Source-reported attachment kind; image excludes stickers and videos. Leave it out unless the question is about attachments.',
          ),
        replyThreadId: replyThreadId(
          "Only this Slack reply chain's records, newest first (whole: true reads the Slack thread)",
        ),
        inbox,
        unread,
        mentionsMe,
        cursor: z
          .string()
          .max(2048)
          .nullish()
          .describe(
            'Pass nextCursor alone to continue exactly the original source, date, Contact, role, group, relationship, thread, reply chain, media, inbox, unread and mentionsMe filters and whole; change filters only after restarting.',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(LIST_RECORDS_MAX)
          .nullish()
          .describe(
            `Eligible records per page (records retained Deleted at source are included, labelled; records deleted from Brief never are), 1–${LIST_RECORDS_MAX} (default 20).`,
          ),
        whole: z
          .boolean()
          .nullish()
          .describe(
            "true: each record's whole text instead of a snippet (to read a chat or thread). A cursor keeps the first page's choice.",
          ),
      },
    },
    async (args) => run('list_records', () => listRecordsTool(deps, withoutNulls(args))),
  );

  server.registerTool(
    'list_threads',
    {
      description: LIST_THREADS_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        sources: z
          .array(z.enum(THREAD_SOURCES))
          .min(1)
          .nullish()
          .describe(
            'Only these thread sources: gmail, apple-mail and outlook-mail threads, imessage and whatsapp chats, slack conversations (channels, DMs, group DMs). Leave it out for all six.',
          ),
        query: z
          .string()
          .max(200)
          .nullish()
          .describe(
            "Words of the thread's name or subject, or a person in a chat. Leave it out to list every thread in scope.",
          ),
        from: bound('Earliest record time counted, inclusive'),
        to: bound('Latest record time counted, exclusive'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(LIST_THREADS_MAX)
          .nullish()
          .describe(`Threads per page, 1–${LIST_THREADS_MAX} (default 20).`),
        cursor: z
          .string()
          .max(2048)
          .nullish()
          .describe('Pass nextCursor alone to continue the same sources, dates and query.'),
      },
    },
    async (args) => run('list_threads', () => listThreadsTool(deps, withoutNulls(args))),
  );

  server.registerTool(
    'count_records',
    {
      description: COUNT_RECORDS_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        files,
        groupBy: z
          .enum(COUNT_GROUP_BY)
          .describe(
            'What to count by: source, account, day, week, month, contact (counterpart people and services) or thread.',
          ),
        sources,
        from: bound('Earliest record time, inclusive'),
        to: bound('Latest record time, exclusive'),
        contactId: z
          .string()
          .max(200)
          .nullish()
          .describe('Only records this Contact took part in (ID from find_people). Leave it out otherwise.'),
        role: z
          .enum(RAG_ROLES)
          .nullish()
          .describe(
            "The Contact's role, or without a contactId the group or relationship party's; requires contactId, group or relationship.",
          ),
        group: z
          .string()
          .max(2000)
          .nullish()
          .describe(
            'Only records with a party in this Brief or imported Contact Group. Use its scopeName from brief_context; a bare name shared by sources is ambiguous and returns qualified choices. Leave it out otherwise.',
          ),
        relationship: z
          .string()
          .max(40)
          .nullish()
          .describe(
            'Only records with a party who is this to the user ("manager", "sister", "partner"), as the user set it. Leave it out unless the question names a relationship.',
          ),
        threadId: threadId("Only this mail thread's, chat's or Slack conversation's records"),
        mediaKind: z
          .enum(MEDIA_KINDS)
          .nullish()
          .describe(
            'Only records with this source-reported attachment kind. Leave it out unless the question is about attachments.',
          ),
        replyThreadId: replyThreadId("Only this Slack reply chain's records"),
        inbox,
        unread,
        mentionsMe,
        limit: z
          .number()
          .int()
          .min(1)
          .max(COUNT_GROUPS_MAX)
          .nullish()
          .describe(`Groups to return, 1–${COUNT_GROUPS_MAX} (default 20).`),
      },
    },
    async (args) => run('count_records', () => countRecordsTool(deps, withoutNulls(args))),
  );

  server.registerTool(
    'find_people',
    {
      description: FIND_PEOPLE_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(200)
          .nullish()
          .describe(
            "An official Contact name, address or phone, or an observed name suggestion. Suggestion matches are marked unapproved and do not establish an alias or pull records. Leave out the query to list a group's members or a relationship.",
          ),
        group: z
          .string()
          .max(2000)
          .nullish()
          .describe(
            'List members of a Brief or imported Contact Group by scopeName from brief_context; ambiguous bare names return qualified choices (alphabetical, up to 20).',
          ),
        relationship: z
          .string()
          .max(40)
          .nullish()
          .describe('List the people who are this to the user ("manager", "sister").'),
      },
    },
    async (args) => run('find_people', () => findPeopleTool(deps, withoutNulls(args))),
  );

  server.registerTool(
    'get_contact',
    {
      description: GET_CONTACT_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        contactId: z.string().min(1).max(200).describe('A Contact id from find_people.'),
      },
    },
    async (args) => run('get_contact', () => getContactTool(deps, args)),
  );

  server.registerTool(
    'calendar_range',
    {
      description: CALENDAR_RANGE_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        from: z.string().max(40).describe('Range start, inclusive (ISO 8601 date or date-time).'),
        to: z.string().max(40).describe('Range end, exclusive (ISO 8601 date or date-time).'),
        contactId: z.string().max(256).nullish().describe('Limit to occurrences involving this Contact.'),
        occurrences: z
          .enum(['next', 'all'])
          .nullish()
          .describe(
            'Use all only for an explicit full schedule or request for every matching occurrence. Otherwise omit.',
          ),
        title: z
          .string()
          .max(512)
          .nullish()
          .describe('A literal part of the requested meeting title. Omit for the whole calendar.'),
      },
    },
    async (args) => run('calendar_range', () => calendarRange(deps, withoutNulls(args))),
  );

  return server;
}
