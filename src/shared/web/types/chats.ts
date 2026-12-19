/** Ask chats, saved source copies and chat events. Part of the shared types (src/shared/web/types.ts re-exports every file here). */
import type { LlmDowngradeReason, LlmProviderId } from './settings.js';
import type { ContentBodyStatus, ContentSource } from './content.js';
import type { ContentContext } from '../context.js';
import type { BodyFormat } from '../sourceBody/bodyDialect.js';

/**
 * One source as Ask sends it: metadata lines plus the WHOLE body (D45). No
 * passage and no shortening — a 150 KB mail body travels whole.
 *
 * `bodyMd` only. The raw `content.body` column (attacker-influenced HTML for
 * mail) never reaches a prompt.
 */
export interface SourceEntry {
  contentId: string;
  source: ContentSource;
  /** The source record's identity. */
  reference?: import('../sourceRetrieval').SavedSourceReference;
  /** The record's revision when its text was sent to the model. */
  sentRevision?: number;
  context: ContentContext;
  /** Unix ms; for an all-day calendar occurrence, its all-day date key. */
  timestamp: number | null;
  /** An all-day calendar occurrence (copies saved before fix-all-day-calendar-dates lack it). */
  allDay?: true;
  title: string | null;
  threadId: string | null;
  bodyStatus: ContentBodyStatus;
  deepLink: string | null;
  participants: { name: string; identifiers: string[] }[];
  /** Calendar metadata_json as "Label: value" lines. Empty for other sources. */
  metadataLines: string[];
  /** Source-reported facts actually sent to the model; absent on older copies. */
  attachmentSummary?: import('../sourceRetrieval').AttachmentSummary;
  attachmentFacts?: import('../sourceRetrieval').AttachmentFacts;
  topics: string[];
  /** Whole body_md; '' when the row has none. */
  bodyMd: string;
  /**
   * The stored body format of the record the copy was built from, for the reader only. It is not part of the text
   * Ask sends. Absent on copies saved earlier and on copies whose text is not the record's body.
   */
  bodyFormat?: BodyFormat;
  /**
   * Where the record lived when its copy was frozen (search-ask-together), for
   * the Sources rail's second line. Never re-derived from live data; absent on
   * copies saved earlier.
   */
  place?: import('./search.js').SearchHitPlace;
}

export type ChatMessageStatus = 'complete' | 'streaming' | 'cancelled' | 'error' | 'interrupted';

/** One sidebar row (D51). */
export interface ChatSummary {
  id: string;
  /** First 60 characters of the first question, or a custom name. */
  title: string;
  titleIsCustom: boolean;
  lastActiveAt: number;
  /** Messages on the head branch (head depth + 1). */
  messageCount: number;
  /** A context item whose content row is gone. */
  hasRemovedSources: boolean;
  streaming: boolean;
  /** The Contact the chat was asked from (add-contact-ask-and-reply D146), followed through merges. */
  contactId?: string;
  /** That Contact's current name. */
  contactName?: string;
  /** Bounded opening question on the active branch. */
  openingQuestion?: string;
  /** Bounded plain-text excerpt of the latest completed answer on the active branch. */
  answerPreview?: string;
}

export interface ChatMessage {
  contactMention?: import('../contactMention').ContactMention;
  id: string;
  chatId: string;
  /** Edits and regenerations are siblings under one parent. */
  parentId: string | null;
  siblingIndex: number;
  siblingCount: number;
  role: 'user' | 'assistant';
  content: string;
  status: ChatMessageStatus;
  /** 'length' shows "Answer cut off at the length limit" (D54). */
  finish: 'stop' | 'length' | null;
  error: string | null;
  provider: LlmProviderId | null;
  modelId: string | null;
  tier: 0 | 1 | 2 | null;
  downgradeReason: LlmDowngradeReason | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** An id the model cited that was never sent became plain text. */
  citationsRemoved: boolean;
  /** `tool-limit`: the answer used every tool call it was allowed (mcp-tool-ask). */
  notice: 'tool-limit' | null;
  createdAt: number;
  updatedAt: number;
}

/** A saved copy of one source entry. Kept through Disconnect (D50). */
export interface ContextItem {
  id: string;
  chatId: string;
  /** The user message that attached it. */
  messageId: string;
  /** Not a foreign key: the content row may be deleted later. */
  contentId: string;
  reference?: import('../sourceRetrieval').SavedSourceReference;
  entry: SourceEntry;
  origin: 'retrieval' | 'manual';
  attachedAt: number;
  /** The content row is gone from Brief; the card says so. */
  sourceRemoved: boolean;
  /** The tool call whose result this copy holds (mcp-tool-ask); null for a reviewed source. */
  toolCallId: string | null;
  /** Whether the model received the whole record or only a snippet of it. */
  sentAs: 'whole' | 'snippet';
  /**
   * The cited record's lifecycle (retain-deleted-source-records), on profiles holding source-owned evidence:
   * `deleted-at-source` keeps the exact sent evidence readable; `deleted-from-brief` leaves only the content-free
   * identity (no title, text, date, metadata or attachment facts in `entry`).
   */
  lifecycle?: import('../sourceLifecycle').SourceLifecycleState;
  /**
   * How the version holding this copy's evidence came to be, while it is readable. `legacy-historical` and
   * `legacy-unverified` mark evidence saved before retained versions existed (the second: no surviving account or
   * trustworthy revision, so it is shown with an explicit legacy warning and never as a current record).
   */
  provenance?: import('../sourceLifecycle').SourceVersionProvenance;
}

/** One tool call an Ask answer made (mcp-tool-ask), in order. */
export interface ChatToolCall {
  id: string;
  /** The assistant message that made it. */
  messageId: string;
  seq: number;
  name: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'ok' | 'error' | 'cancelled';
  error: string | null;
  /** Exactly what the model received, materialized from source-owned evidence; null until the call finishes. */
  resultText: string | null;
  /** Records whose text the result carried. */
  recordIds: string[];
  /**
   * Records whose evidence in this result was deleted from Brief (retain-deleted-source-records): `resultText`
   * carries a content-free "Deleted from Brief" segment in their place, or no source text at all for a result that
   * could not be separated by record. Absent on profiles without source-owned evidence.
   */
  purgedRecordIds?: string[];
  startedAt: number;
  finishedAt: number | null;
}

export interface ChatView {
  chat: ChatSummary & {
    draft: string;
    viewAnchorMessageId: string | null;
    headMessageId: string | null;
  };
  /** Head branch, oldest first. */
  messages: ChatMessage[];
  /** Items attached on the head branch. */
  items: ContextItem[];
  /** File pages sent by tools on the head branch, bound to their exact revision. */
  files?: SavedFileCitation[];
  /** Tool calls made by answers on the head branch, oldest first. */
  toolCalls: ChatToolCall[];
}

export interface SavedFileCitation {
  id: string;
  chatId: string;
  messageId: string;
  citationId: string;
  fileId: string;
  revision: string;
  page: number;
  title: string;
  source: string;
  snippet: string;
  status: string;
  live: boolean;
  sentText: string;
}

export interface ChatPage {
  rows: ChatSummary[];
  nextCursor: string | null;
}

/** A tool call started or finished (mcp-tool-ask): the row as stored now. */
export interface ChatToolEvent {
  chatId: string;
  messageId: string;
  toolCall: ChatToolCall;
  seq: number;
}

/**
 * Streamed text, batched every 50 ms (D63). `offset` is where `text` starts in
 * the message, so a renderer that reopened mid-answer can tell "next" from
 * "already have it" (D64). Keep the highest `seq`.
 */
export interface ChatDeltaEvent {
  chatId: string;
  messageId: string;
  offset: number;
  text: string;
  seq: number;
}

/** A message changed state (started, finished, cancelled, failed). */
export interface ChatStateEvent {
  chatId: string;
  message: ChatMessage;
  seq: number;
}

/** The sidebar list should reload. */
export interface ChatsChangedEvent {
  seq: number;
}
