/** Types for fixture-core.mjs, the one iMessage fixture shared by the stub and the in-process fake. */
export type ImsgFixtureScenario =
  | 'default'
  | 'stall'
  | 'malformed'
  | 'wrong-chat'
  | 'exit'
  | 'slow'
  | 'shared-landline'
  | 'later-arrival'
  | 'media'
  | 'source-formatting'
  | 'source-timeline-reference'
  | 'send-before-dispatch-fail'
  | 'send-automation-denied'
  | 'send-post-native-exit'
  | 'send-post-native-hold'
  | 'send-malformed-reply'
  | 'send-missing-guid';
/** One send call's outcome: `accept` (the default reply) or a send scenario (complete-uat-ws08-compose-sending D8). */
export type ImsgFixtureSendOutcome = 'accept' | Extract<ImsgFixtureScenario, `send-${string}`>;
export interface ImsgFixtureOptions {
  now?: number;
  scenario?: ImsgFixtureScenario;
  sendStatePath?: string;
  /**
   * IMSG_STUB_SEND_SEQUENCE: a comma list of send outcomes (the `send-` prefix may be dropped), one per send call in
   * order, the last repeating; it overrides a send scenario. An unknown name throws.
   */
  sendSequence?: string;
  /**
   * Where attachment originals live; defaults to seeds/imsg-fixture/attachments, and for the
   * media scenario's attachments to the corpus folder (MEDIA_CORPUS_ROOT).
   */
  attachmentsRoot?: string;
  delayMs?: number;
}
export interface ImsgFixtureCorpus {
  chats: Array<Record<string, unknown> & { id: number; guid: string; last_message_at: string }>;
  history: Map<
    number,
    Array<
      Record<string, unknown> & { id: number; guid?: string; created_at: string; is_from_me: boolean; text: string }
    >
  >;
}
/** Faults a test can switch on and off (make-source-imports-resilient 15.3). */
export interface ImsgFixtureFaults {
  /** The chats whose history request never gets an answer. */
  silentChats: Set<number>;
  /** The chat list answers with a `chats` field that is not a list. */
  chatListForm: boolean;
}
export interface ImsgFixtureServer {
  corpus: ImsgFixtureCorpus;
  faults: ImsgFixtureFaults;
  handle(line: string): Promise<{ lines: string[]; exit?: number; hold?: boolean }>;
  historyCalls(): number;
}
export const DEFAULT_ATTACHMENTS_ROOT: string;
/** The text of the `source-formatting` scenario's message from alice (preserve-source-formatting 6.1). */
export const FIXTURE_FORMATTED: string;
export const SEND_OUTCOMES: readonly ImsgFixtureSendOutcome[];
/** The one shape of a Messages Automation denial (-1743), as imsg v0.8.1 reports it (docs/sources/imessage.md). */
export const AUTOMATION_DENIED: { code: -32603; message: 'Internal error'; data: string };
export function parseSendSequence(value: string | undefined): ImsgFixtureSendOutcome[] | null;
export const MEDIA_CORPUS_ROOT: string;
export function buildImsgCorpus(options?: ImsgFixtureOptions): ImsgFixtureCorpus;
export function createImsgFixtureServer(options?: ImsgFixtureOptions): ImsgFixtureServer;
