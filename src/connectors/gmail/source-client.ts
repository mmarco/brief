/**
 * The Gmail acquisition seam (add-browser-session-sources D14). `runGmailSource` reads Gmail only through this
 * interface. The browser-session client (`createGmailBrowserClient`, browser/client.ts) implements it. The value types
 * are the mapper's existing input types, so payloads, mappers and repositories do not change.
 */
import type { GmailSourceMessage } from './source-mapper';

/** One page of the account's muted thread ids (IDs only). */
export interface MutedThreadPage {
  threadIds: string[];
  nextPageToken: string | null;
  complete: boolean;
}

export interface GmailProfile {
  emailAddress: string;
  messagesTotal?: number;
  threadsTotal?: number;
  historyId: string;
}

/**
 * 1 list entry of another form: its id, or for an entry with no id a digest of its stable fields, the same at each read
 * of the entry (review S5).
 */
export type GmailListFault = string | { digest: string };

/** 1 page of a message list or of the changes. */
export interface GmailSourceListPage {
  ids: string[];
  nextPageToken?: string;
  bad?: GmailListFault[];
  badThreads?: GmailListFault[];
}

export interface GmailSourceClient {
  /** How many message reads may run at the same time. */
  readonly concurrency: number;
  getProfile(): Promise<GmailProfile>;
  /**
   * 1 page of message ids. `bad`: the message entries of another form on the page, each with its message id or the
   * digest of an entry with no id (make-source-imports-resilient 4.2). The connector sets their messages aside.
   * `badThreads`: the thread entries of another form, each with its thread id or a digest. Such an entry lists none of
   * its messages, so the connector sets the thread aside and reads it again with `listSourceThread` (review M3).
   */
  listSourceMessages(q: string, pageToken?: string): Promise<GmailSourceListPage>;
  getSourceMessage(id: string, refreshLabels?: boolean): Promise<GmailSourceMessage>;
  sourceHistory(startHistoryId: string, pageToken?: string): Promise<GmailSourceListPage & { historyId: string }>;
  /**
   * The ids of every message of 1 thread, by the thread's id. An empty list for a thread that Gmail no longer gives.
   * An answer of another form for this thread is a `SourceItemError` of kind `thread`. A client whose lists never
   * give a thread entry of another form need not have it.
   */
  listSourceThread?(threadId: string): Promise<{ ids: string[] }>;
  downloadSourceAttachment(messageId: string, attachmentId: string, path: string, signal?: AbortSignal): Promise<void>;
  readMutedThreadPage(after: string | null, signal?: AbortSignal): Promise<MutedThreadPage>;
}

/**
 * A message that a read could not return any more, without proof that Gmail deleted it (add-browser-session-sources
 * D5a). The connector skips it and keeps a held record as it is: absence deletes nothing.
 */
export class GmailSourceAbsentError extends Error {
  constructor() {
    super('the Gmail message is not available in this read');
    this.name = 'GmailSourceAbsentError';
  }
}
