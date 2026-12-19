/**
 * The Slack acquisition seam (add-browser-session-sources D14). The Slack driver (src/main/slackSourceDriver.ts) reads
 * a workspace only through this interface. createSlackBrowserWorkspaceSource (browser/workspaceSource.ts) implements
 * it with Slack's web API methods in the workspace's signed-in page; the view reads what the reads of this worker
 * brought into memory. No store is written.
 *
 * The interface is stated in source terms: the catalog, unread counts, picker suggestions, users and their profiles,
 * custom emoji, files, messages after a timestamp, threads and their replies. It names no row id and no insertion
 * order: a walk's own progress is the oldest timestamp it read (`walkedOldest`). Each `read…` method makes the requests
 * of one pace class and makes their answers visible in the next `view()`. The value types are the mapper's input types
 * (rows.ts).
 */
import type { CatalogProgress } from '../../shared/web/importProgress';
import type { SetAsideItem } from '../../source/itemErrors';
import type { ItemFaultTally } from '../shared/itemGuard';
import type {
  SlackCatalogRow,
  SlackConversationRow,
  SlackEmojiRow,
  SlackFileRow,
  SlackFollowedThreadRow,
  SlackMessageRow,
  SlackSelfRow,
  SlackSweepHitRow,
  SlackSweepStateRow,
  SlackThreadCountsRow,
  SlackUserRow,
} from './rows';

/** Requests per minute per class (D119); Brief passes them on every read. */
export interface SlackPace {
  history: number;
  files: number;
  search: number;
  meta: number;
}

/**
 * One conversation for a walk: its Slack id, the oldest timestamp to reach and, to continue a walk cut short, an
 * exclusive upper bound: the walk goes from `until` down to `since`.
 */
export interface SlackWalkTarget {
  id: string;
  since: string;
  until?: string;
}

/** One thread whose replies to read, from `since` ('' = the whole thread). */
export interface SlackThreadTarget {
  conversation: string;
  thread_ts: string;
  since: string;
}

/**
 * One set-aside message to read again (make-source-imports-resilient 9.2): its conversation, its timestamp, the thread
 * of a reply, its set-aside key and its reason code.
 */
export interface SlackMessageTarget {
  repair?: boolean;
  conversationId: string;
  ts: string;
  threadTs?: string;
  key: string;
  code: string;
}

/** One conversation to search for thread replies newer than `after_ts`. */
export interface SlackSweepTarget {
  conversation: string;
  after_ts: string;
}

/** One read of the followed-threads view: `reached` is false when it stopped at its page cap. */
export interface SlackThreadsResult {
  pages: number;
  threads: number;
  newestLatestReply: string;
  reached: boolean;
}

/**
 * A walk's progress: `conversation` when one conversation is complete (or `unavailable`), `page` for each page of one
 * being walked, `users` for the profile refresh.
 */
export interface SlackSyncProgress {
  phase: 'conversation' | 'page' | 'users';
  done: number;
  total: number;
  conversationId?: string;
  unavailable?: boolean;
  messages?: number;
}

/**
 * Slack refused one conversation's own request: its walk ended there, what it read stays, and the walk went on with
 * the next conversation. `code` is Slack's error string (restricted_action, team_access_not_granted, …).
 */
export interface SlackConversationError {
  conversationId: string;
  code: string;
}

/** Slack refused one thread's replies: the read went on with the next thread or with the conversation's walk. */
export interface SlackThreadError {
  conversationId: string;
  threadTs: string;
  code: string;
}

/** What happened to one custom emoji image: a fixed set, never free text. */
export type SlackEmojiOutcome = 'ok' | 'too-large' | 'http-error' | 'redirect-refused' | 'unreachable' | 'not-listed';

/** One emoji image of a download run. `file` is the staged file's name (the sha256 of the image address), only for `ok`. */
export interface SlackEmojiFetchLine {
  name: string;
  outcome: SlackEmojiOutcome;
  file?: string;
}

/**
 * Options of one read: the run's abort signal, and the run's fault tally (make-source-imports-resilient D2). A source
 * without the run's tally counts in its own.
 */
export interface SlackReadOptions {
  signal?: AbortSignal;
  tally?: ItemFaultTally;
}

/** Options of a catalog, counts or suggestion read: the run's abort signal and the read's progress as it arrives. */
export interface SlackCatalogReadOptions extends SlackReadOptions {
  onCatalogProgress?: (p: Partial<CatalogProgress>) => void;
}

/** A conversation that the unread counts report and the catalog does not know yet (a new DM since the last read). */
export interface SlackCountsOnlyRow {
  conversation_id: string;
  kind: 'channel' | 'im' | 'mpim';
  last_read: string;
  latest: string;
}

/** What a workspace source holds from its reads. Synchronous. `close` ends the view. */
export interface SlackWorkspaceView {
  close(): void;
  /** The signed-in workspace and user, once the catalog was read. */
  self(): SlackSelfRow | null;
  /** Every conversation the catalog knows, with counts, section and suggestion signals. */
  catalog(): SlackCatalogRow[];
  /** Conversations the unread counts report that the catalog does not know. */
  countsOnly(): SlackCountsOnlyRow[];
  /** The user's VIPs. */
  vipUsers(): string[];
  /** The workspace's custom emoji list as the last emoji read held it, by name. */
  emoji(): SlackEmojiRow[];
  /** One user's profile, or null when no read brought it. */
  user(id: string): SlackUserRow | null;
  /** What the source knows about one conversation (name, kind, members). */
  conversation(id: string): SlackConversationRow | null;
  /** The files of one message, in a stable order. */
  files(conversationId: string, ts: string): SlackFileRow[];
  /** A stamp that moves whenever a held profile changes, or null with no profile. */
  profilesUpdatedAt(): string | null;
  /** The ids of profiles that changed after `stamp` (null: every profile), in id order, at most `limit`. */
  profilesUpdatedAfter(stamp: string | null, limit: number): string[];
  /**
   * The ids of users who posted in, replied in or are DM partners of these conversations, plus `selfId` and
   * `catalogUserIds`, whose profile the source holds, in id order.
   */
  seenUserIds(conversationIds: readonly string[], selfId: string, catalogUserIds?: readonly string[]): string[];
  /**
   * One page of a conversation's messages (thread replies included) with `ts >= since` and `ts > after`, oldest
   * first. Deleted messages are left out.
   */
  messagesAfter(
    conversationId: string,
    since: string,
    after: string | null,
    selfId: string,
    limit: number,
  ): SlackMessageRow[];
  /** One held message by its exact timestamp, or null. */
  chatMentionMessage(conversationId: string, ts: string, selfId: string): SlackMessageRow | null;
  /**
   * The messages of a conversation that the reads could not use (`setAside`), and the set-aside messages that a read
   * again did not find (`gone`, by key). A source that never sets a message aside leaves it out.
   */
  setAsideMessages?(conversationId: string): { setAside: SetAsideItem[]; gone: string[] };
  /** The import committed these set-aside and gone messages of a conversation: they are not given again. */
  setAsideRecorded?(conversationId: string, keys: readonly string[]): void;
  /** The newest held top-level message of a conversation at or after `since`, or null. */
  newestTopLevelTs(conversationId: string, since: string): string | null;
  /**
   * The oldest point at or after `since` and below `until` (null: no upper bound) that the last walk of this
   * conversation reached, or null when it reached none. `firstPageMessages` is the size of the walk's first history
   * page, when the walk reported it: a page of n messages read from `until` down reached at least the n-th newest.
   */
  walkedOldest(conversationId: string, since: string, until: string | null, firstPageMessages?: number): string | null;
  /** Every thread the followed-threads view listed, newest reply first. */
  followedThreads(): SlackFollowedThreadRow[];
  /** The threads section of the last unread counts; null before any. */
  threadCounts(): SlackThreadCountsRow | null;
  /** The last thread-reply search of each of these conversations; one never searched has no row. */
  sweepStates(conversationIds: readonly string[]): SlackSweepStateRow[];
  /** The replies the last search found in a conversation newer than `after` ('' = all), oldest first. */
  sweepHits(conversationId: string, after: string): SlackSweepHitRow[];
}

/** Options of a walk: its yield signal and what it reports as it goes. */
export interface SlackWalkOptions extends SlackReadOptions {
  /** The walk stops at a page boundary when this file appears, and resolves with `yielded`. */
  yieldFile?: string;
  onProgress?: (p: SlackSyncProgress) => void;
  /**
   * Slack refused a whole conversation, or its history repeated its cursor or answered 5xx after the retries (an item
   * code of the conversation): the walk goes on with the next one.
   */
  onConversationError?: (e: SlackConversationError) => void;
  /** Slack refused one thread inside a walk: the conversation's walk goes on. */
  onThreadError?: (e: SlackThreadError) => void;
}

/** One conversation that an import needs, from `since` up to `until` (none: Slack's newest message). */
export interface SlackPrepareTarget {
  conversationId: string;
  since: string;
  until?: string;
  /** Slack refused the conversation and its backoff has not passed: the source makes no Slack request for it. */
  waiting?: boolean;
}

/** What the read before an import did, by conversation. Only `read` conversations and held ones can be imported. */
export interface SlackPrepareResult {
  /** Slack refused the conversation's history, with Slack's code: the conversation waits out a backoff. */
  refused: SlackConversationError[];
  /** Slack no longer shows the conversation (`channel_not_found`, `is_archived`). */
  unavailable: string[];
  /** Waiting out an earlier refusal, and not held: nothing was read. */
  waiting: string[];
  /** Read down to `since` in this step. */
  read: string[];
}

/** One workspace as the driver reads it. One request at a time: the driver's turn and pace wrap every call. */
export interface SlackWorkspaceSource {
  /** Opens a view of what the source holds. Throws `SourceContractError` when the source cannot be read. */
  view(): SlackWorkspaceView;
  /** Reads the catalog, its sections and the user's preferences (`meta`). */
  readCatalog(pace: SlackPace, o?: SlackCatalogReadOptions): Promise<void>;
  /** Reads the unread counts (`meta`). */
  readCounts(pace: SlackPace, o?: SlackCatalogReadOptions): Promise<void>;
  /** Searches the user's own messages and mentions for the picker's suggestions (`search`, `meta`). */
  readSuggestions(pace: SlackPace, o?: SlackCatalogReadOptions): Promise<void>;
  /** Reads the workspace's custom emoji list (`meta`). */
  readEmojiList(pace: SlackPace, o?: SlackReadOptions): Promise<void>;
  /**
   * Downloads the images of the named emoji of the held list into `outDir`, one at a time, without a Slack token or
   * cookie. Stops after the image in flight when `yieldFile` appears. Each staged file is untrusted.
   */
  fetchEmojiImages(
    names: readonly string[],
    outDir: string,
    yieldFile: string,
    o?: SlackReadOptions & { onImage?: (line: SlackEmojiFetchLine) => void },
  ): Promise<{ yielded: boolean }>;
  /**
   * Walks the named conversations, each from `until` (or Slack's newest message) down to `since`, newest first, with
   * the replies of the threads it meets (`history`, `meta`). What it reads shows in the next view.
   */
  walk(targets: readonly SlackWalkTarget[], pace: SlackPace, o?: SlackWalkOptions): Promise<{ yielded?: boolean }>;
  /** Reads the followed-threads view, newest reply first, down to `untilTs` (null: up to the page cap) (`meta`). */
  readFollowedThreads(
    untilTs: string | null,
    pace: SlackPace,
    o?: SlackReadOptions,
  ): Promise<SlackThreadsResult & { yielded?: boolean }>;
  /** Reads the replies of the named threads (`history`, `meta`). A refused thread goes to `onThreadError`. */
  readThreadReplies(
    targets: readonly SlackThreadTarget[],
    pace: SlackPace,
    o?: SlackReadOptions & { onThreadError?: (e: SlackThreadError) => void },
  ): Promise<void>;
  /** Searches each named conversation for thread replies after its point (`search`). */
  searchThreadReplies(targets: readonly SlackSweepTarget[], pace: SlackPace, o?: SlackReadOptions): Promise<void>;
  /**
   * Reads the planned conversations that an import needs and that the source does not hold, before Brief imports them
   * (`history`). A conversation that the result names is not held: Brief does not import it, and its owed range stays.
   */
  prepareImport(
    targets: readonly SlackPrepareTarget[],
    pace: SlackPace,
    o?: SlackReadOptions,
  ): Promise<SlackPrepareResult>;
  /**
   * Reads each set-aside message again at its own timestamp, in its conversation's history or its thread's replies
   * (`history`). A message that now has its form is held; one that still has another form, or whose read fails, is set
   * aside again; one that the answer does not hold is gone. A source that cannot read 1 message leaves it out.
   */
  readMessages?(targets: readonly SlackMessageTarget[], pace: SlackPace, o?: SlackReadOptions): Promise<void>;
  /** Downloads one held file to a Brief-chosen absolute path (`files`). */
  downloadFile(
    fileId: string,
    outputPath: string,
    pace: SlackPace,
    o?: SlackReadOptions,
  ): Promise<{ size: number; sha256: string }>;
}
