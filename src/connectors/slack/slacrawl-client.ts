/**
 * SlacrawlClient — the ONE owner of spawning Brief's pinned slacrawl fork
 * (add-slack-source, D115). Pure Node: main uses it to verify a sign-in and to
 * sign Brief's session out at Disconnect; the backfill worker for the catalog,
 * counts, suggestions, history walks, the followed-threads view, thread
 * replies, the thread-reply sweep and file downloads.
 *
 *   Brief ──spawn(slacrawl brief <one of the pinned commands> --db <store>/slacrawl.db …)──▶ slacrawl
 *          ◀── stdout: one JSON event per line (start, progress, rate_limited, conversation_error, thread_error, done, error) ──┘
 *
 * ── The command boundary ──────────────────────────────────────────────────
 * The fork refuses any Slack method outside its compiled read-only list; this
 * module is the second fence. There is no generic run(args): a command outside
 * SLACRAWL_COMMANDS cannot be expressed, and `assertAllowed` refuses any argv
 * that is not one of the pinned shapes before a process starts.
 *
 * ── The session ───────────────────────────────────────────────────────────
 * The user's xoxc token and d cookie travel ONLY in the child's environment
 * (SLACK_TOKEN, SLACK_COOKIE), never argv, which any same-user process can
 * read (the gog rule). The child gets a minimal env: no API key, no other
 * Brief credential. HTTPS_PROXY is passed when main resolved one for Slack.
 *
 * ── Framing ───────────────────────────────────────────────────────────────
 * Events are split with src/shared/node/lines.ts on '\n' only, never
 * node:readline. Errors carry codes, never helper text, message text or ids.
 */
import { spawnOwned as nodeSpawn } from '../../shared/node/ownedProcess';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { onLines } from '../../shared/node/lines.js';
import type {
  SlackDeliveryCheck,
  SlackDeliveryResult,
  SlackSendExecution,
  SlackSendOutcome,
} from '../../shared/web/slackSend.js';
import { SLACK_SEND_INPUT_BYTES, SLACK_SEND_DEADLINE_MS } from '../../shared/web/slackSend.js';
import { SLACK_REACTIONS_EXT_VERSION } from './schema.js';
import { SlackStoreReader } from './store-reader.js';

export type SlacrawlErrorCode =
  | 'slack-helper-missing'
  | 'slack-helper-failed'
  | 'slack-helper-stalled'
  | 'slack-helper-malformed'
  | 'slack-invalid-auth'
  | 'slack-rate-paused'
  | 'slack-offline'
  | 'slack-not-found'
  | 'slack-forbidden'
  | 'slack-file-gone'
  | 'slack-schema-drift'
  | 'slack-cancelled'
  | 'slack-command-refused';

export class SlacrawlError extends Error {
  constructor(
    readonly code: SlacrawlErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'SlacrawlError';
  }
}

/** Slack no longer accepts the session (signed out, expired or revoked). */
export class SlackSessionLostError extends SlacrawlError {
  constructor() {
    super('slack-invalid-auth');
    this.name = 'SlackSessionLostError';
  }
}
export class SlackReadYieldedError extends Error {
  constructor() {
    super('slack-read-yielded');
  }
}

/**
 * The pinned command shapes (slacrawl fork brief-v0.2.x, `slacrawl brief`;
 * `slacrawl.lock.json` names the exact tag). Placeholders in braces are the
 * only substitutions; a test pins this table.
 */
export const SLACRAWL_COMMANDS = {
  authTest: ['brief', 'auth-test'],
  authSignout: ['brief', 'auth-signout'],
  // brief-v0.2.6 (erase-helper-cached-records): Delete from Brief erases one message from the workspace's own store,
  // offline (no session in its environment), and the store suppresses that identity against later reads.
  eraseMessage: [
    'brief',
    'erase-message',
    '--db',
    '{db}',
    '--team',
    '{team}',
    '--conversation',
    '{conversation}',
    '--ts',
    '{ts}',
  ],
  boot: ['brief', 'boot', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
  counts: ['brief', 'counts', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
  suggest: [
    'brief',
    'suggest',
    '--db',
    '{db}',
    '--since-days',
    '365',
    '--rpm-search',
    '{rpmSearch}',
    '--rpm-meta',
    '{rpmMeta}',
  ],
  sync: [
    'brief',
    'sync',
    '--db',
    '{db}',
    '--conversations-file',
    '{file}',
    '--rpm-history',
    '{rpmHistory}',
    '--rpm-meta',
    '{rpmMeta}',
  ],
  filesFetch: [
    'brief',
    'files-fetch',
    '--db',
    '{db}',
    '--file',
    '{fileId}',
    '--output',
    '{out}',
    '--rpm-files',
    '{rpmFiles}',
  ],
  // Ext version 2: the followed-threads view (whole, or down to the newest reply Brief has seen),
  // replies of named threads, and the per-conversation thread-reply search.
  threads: ['brief', 'threads', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
  threadsUntil: ['brief', 'threads', '--db', '{db}', '--until-ts', '{ts}', '--rpm-meta', '{rpmMeta}'],
  replies: [
    'brief',
    'replies',
    '--db',
    '{db}',
    '--threads-file',
    '{file}',
    '--rpm-history',
    '{rpmHistory}',
    '--rpm-meta',
    '{rpmMeta}',
  ],
  sweep: ['brief', 'sweep', '--db', '{db}', '--conversations-file', '{file}', '--rpm-search', '{rpmSearch}'],
  send: ['brief', 'send', '--db', '{db}', '--request-stdin'],
  sendStatus: ['brief', 'send-status', '--db', '{db}', '--request-stdin'],
  // brief-v0.2.9 (add-emoji-reactions-and-picker D3): the user's own reaction on one named message, and the read of
  // that message's reactions. The request travels on stdin only; a store below extension 7 never reaches them.
  react: ['brief', 'react', '--db', '{db}', '--request-stdin'],
  reactionStatus: ['brief', 'reaction-status', '--db', '{db}', '--request-stdin'],
  // brief-v0.2.8 (add-slack-custom-emoji-images): the workspace's custom emoji list, and the download of named emoji
  // images from Slack's public image host. `emoji-fetch` has one shape, always with the yield file, and takes names,
  // never addresses.
  emoji: ['brief', 'emoji', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
  emojiFetch: [
    'brief',
    'emoji-fetch',
    '--db',
    '{db}',
    '--out',
    '{out}',
    '--names-file',
    '{file}',
    '--yield-file',
    '{yieldFile}',
  ],
  bootYield: ['brief', 'boot', '--db', '{db}', '--rpm-meta', '{rpmMeta}', '--yield-file', '{yieldFile}'],
  countsYield: ['brief', 'counts', '--db', '{db}', '--rpm-meta', '{rpmMeta}', '--yield-file', '{yieldFile}'],
  suggestYield: [
    'brief',
    'suggest',
    '--db',
    '{db}',
    '--since-days',
    '365',
    '--rpm-search',
    '{rpmSearch}',
    '--rpm-meta',
    '{rpmMeta}',
    '--yield-file',
    '{yieldFile}',
  ],
  syncYield: [
    'brief',
    'sync',
    '--db',
    '{db}',
    '--conversations-file',
    '{file}',
    '--rpm-history',
    '{rpmHistory}',
    '--rpm-meta',
    '{rpmMeta}',
    '--yield-file',
    '{yieldFile}',
  ],
  repliesYield: [
    'brief',
    'replies',
    '--db',
    '{db}',
    '--threads-file',
    '{file}',
    '--rpm-history',
    '{rpmHistory}',
    '--rpm-meta',
    '{rpmMeta}',
    '--yield-file',
    '{yieldFile}',
  ],
  threadsYield: ['brief', 'threads', '--db', '{db}', '--rpm-meta', '{rpmMeta}', '--yield-file', '{yieldFile}'],
  threadsUntilYield: [
    'brief',
    'threads',
    '--db',
    '{db}',
    '--until-ts',
    '{ts}',
    '--rpm-meta',
    '{rpmMeta}',
    '--yield-file',
    '{yieldFile}',
  ],
  sweepYield: [
    'brief',
    'sweep',
    '--db',
    '{db}',
    '--conversations-file',
    '{file}',
    '--rpm-search',
    '{rpmSearch}',
    '--yield-file',
    '{yieldFile}',
  ],
} as const satisfies Record<string, readonly string[]>;
export type SlacrawlCommand = keyof typeof SLACRAWL_COMMANDS;

type Placeholder =
  | 'db'
  | 'file'
  | 'out'
  | 'fileId'
  | 'ts'
  | 'team'
  | 'conversation'
  | 'rpmMeta'
  | 'rpmSearch'
  | 'rpmHistory'
  | 'rpmFiles'
  | 'yieldFile';
const PLACEHOLDER = /^\{(db|file|out|fileId|ts|team|conversation|rpmMeta|rpmSearch|rpmHistory|rpmFiles|yieldFile)\}$/;
const RPM = /^[1-9]\d{0,3}$/;
/** Every placeholder has a fixed form, checked before a process starts. */
const FORMS: Record<Placeholder, (v: string) => boolean> = {
  db: (v) => isAbsolute(v) && v.endsWith('.db'),
  file: (v) => isAbsolute(v) && v.endsWith('.json'),
  out: (v) => isAbsolute(v),
  fileId: (v) => /^F[A-Z0-9]{2,40}$/.test(v),
  ts: (v) => /^\d{1,12}\.\d{1,6}$/.test(v),
  team: (v) => /^[A-Z0-9]{2,40}$/.test(v),
  conversation: (v) => /^[A-Z0-9]{2,40}$/.test(v),
  rpmMeta: (v) => RPM.test(v),
  rpmSearch: (v) => RPM.test(v),
  rpmHistory: (v) => RPM.test(v),
  rpmFiles: (v) => RPM.test(v),
  yieldFile: (v) => isAbsolute(v),
};

/** Refuse any argv that is not one pinned shape with well-formed values. */
export function assertAllowed(argv: readonly string[]): SlacrawlCommand {
  for (const [name, shape] of Object.entries(SLACRAWL_COMMANDS) as Array<[SlacrawlCommand, readonly string[]]>) {
    if (shape.length !== argv.length) continue;
    if (
      shape.every((part, i) => {
        const m = PLACEHOLDER.exec(part),
          value = argv[i] ?? '';
        if (!m) return part === value;
        return value.length > 0 && !value.startsWith('-') && FORMS[m[1] as Placeholder](value);
      })
    )
      return name;
  }
  throw new SlacrawlError('slack-command-refused');
}

function build(command: SlacrawlCommand, values: Partial<Record<Placeholder, string | undefined>> = {}): string[] {
  const argv = SLACRAWL_COMMANDS[command].map((part) => {
    const m = PLACEHOLDER.exec(part);
    return m ? (values[m[1] as Placeholder] ?? '') : part;
  });
  assertAllowed(argv);
  return argv;
}

// ─── events ────────────────────────────────────────────────────────────────

const eventSchema = z.object({ event: z.string().min(1) }).catchall(z.unknown());
export type SlacrawlEvent = z.infer<typeof eventSchema>;

const HELPER_CODES: Record<string, SlacrawlErrorCode> = {
  'invalid-auth': 'slack-invalid-auth',
  'rate-paused': 'slack-rate-paused',
  offline: 'slack-offline',
  'not-found': 'slack-not-found',
  forbidden: 'slack-forbidden',
  'file-gone': 'slack-file-gone',
  'ext-too-new': 'slack-schema-drift',
  'method-not-allowed': 'slack-command-refused',
  usage: 'slack-command-refused',
};

/** Slack's own error code, as the helper reports a refusal: never message text. */
const SLACK_ERROR_CODE = /^[a-z0-9_.-]{1,64}$/;
/** A Slack conversation id (C…, D…, G…). */
const SLACK_CONVERSATION_ID = /^[A-Z0-9]{2,40}$/;
const conversationErrorSchema = z.object({
  conversation_id: z.string().regex(SLACK_CONVERSATION_ID),
  code: z.string().regex(SLACK_ERROR_CODE),
});
const threadErrorSchema = conversationErrorSchema.extend({ thread_ts: z.string().regex(/^\d{1,12}\.\d{1,6}$/) });

/**
 * Slack refused one conversation's own request (fork brief-v0.2.3,
 * `conversation_error`): its walk ended there, what it committed stays, and
 * the helper went on with the next conversation. `code` is Slack's error
 * string (restricted_action, team_access_not_granted, ekm_access_denied, …).
 */
export interface SlackConversationError {
  conversationId: string;
  code: string;
}
/**
 * Slack refused one thread's replies (`thread_error`): in `replies` (brief-v0.2.3) the helper went on with the next
 * thread; inside `sync`'s walk (brief-v0.2.4) it skipped the thread and went on with the conversation's walk.
 */
export interface SlackThreadError {
  conversationId: string;
  threadTs: string;
  code: string;
}

/** A helper error code to Brief's. Anything unknown is a generic failure. */
export function classifyHelperCode(code: unknown): SlacrawlErrorCode {
  return (typeof code === 'string' && HELPER_CODES[code]) || 'slack-helper-failed';
}

// ─── results ───────────────────────────────────────────────────────────────

const authSchema = z.object({
  team_id: z.string().min(1),
  team: z.string(),
  user_id: z.string().min(1),
  user: z.string(),
  url: z.string(),
  enterprise_id: z.string().optional().default(''),
});
export interface SlackAuth {
  teamId: string;
  team: string;
  userId: string;
  user: string;
  url: string;
  enterpriseId: string;
}

/** The local erase's deadline: its one-time first-erase rebuild of a large store included. */
export const ERASE_DEADLINE_MS = 30 * 60_000;
const eraseSchema = z.object({
  erase: z.object({
    erased: z.boolean(),
    remaining: z.literal(0),
    checkpoint: z.enum(['truncated', 'busy']),
  }),
});

/**
 * The catalog read's progress (brief-v0.2.7, show-import-progress D7): phase
 * names, counts and a reached time only. A line that does not match is
 * ignored, never a failure: the counts are for the sign-in dialog, and an
 * older helper sends none.
 */
const count = z.number().int().nonnegative();
const catalogProgressSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('catalog'), channels: count, direct_messages: count }),
  z.object({ phase: z.literal('counts'), conversations: count, unread: count }),
  z.object({
    phase: z.literal('suggest'),
    reached_ts: z
      .string()
      .regex(/^\d{1,12}$/)
      .optional(),
    suggested: count.optional(),
  }),
]);
export type CatalogProgressUpdate = Partial<import('../../shared/web/importProgress').CatalogProgress>;

/** A progress event of the catalog read, as Brief's fields, or null for any other line. */
function catalogProgress(e: SlacrawlEvent): CatalogProgressUpdate | null {
  if (e.event !== 'progress') return null;
  const parsed = catalogProgressSchema.safeParse(e);
  if (!parsed.success) return null;
  const p = parsed.data;
  if (p.phase === 'catalog') return { phase: 'catalog', channels: p.channels, directMessages: p.direct_messages };
  if (p.phase === 'counts') return { phase: 'counts', unread: p.unread };
  if (p.reached_ts === undefined && p.suggested === undefined) return null;
  return {
    phase: 'suggest',
    ...(p.reached_ts === undefined ? {} : { suggestReachedAt: Number(p.reached_ts) * 1000 }),
    ...(p.suggested === undefined ? {} : { suggested: p.suggested }),
  };
}

/** Run options for a catalog read: its progress, as it arrives. */
type CatalogRunOptions = RunOptions & { onCatalogProgress?: (p: CatalogProgressUpdate) => void };

function withCatalogProgress(opts: CatalogRunOptions): RunOptions {
  const { onCatalogProgress, ...rest } = opts;
  if (!onCatalogProgress) return rest;
  return {
    ...rest,
    onEvent: (e) => {
      rest.onEvent?.(e);
      const p = catalogProgress(e);
      if (p) onCatalogProgress(p);
    },
  };
}

const bootSchema = z.object({
  boot: z.object({
    team_id: z.string(),
    user_id: z.string(),
    conversations: z.number(),
    starred: z.number(),
    muted: z.number(),
    sections: z.number(),
    vips: z.number(),
    mpdms_complete: z.boolean(),
  }),
});
export type SlackBootSummary = z.infer<typeof bootSchema>['boot'];

const countsSchema = z.object({ counts: z.object({ conversations: z.number(), unread: z.number() }) });
const suggestSchema = z.object({
  suggest: z.object({ from_me_total: z.number(), mentions_total: z.number(), conversations: z.number() }),
});
const syncSchema = z.object({ workspace_id: z.string(), conversations: z.number() });
const fileSchema = z.object({ file: z.object({ file_id: z.string(), size: z.number(), sha256: z.string() }) });
const threadsSchema = z.object({
  threads: z.object({ pages: z.number(), threads: z.number(), newest_latest_reply: z.string(), reached: z.boolean() }),
});
// `failed` (brief-v0.2.3): threads reported by `thread_error`; an older helper never refuses a thread on its own.
const repliesSchema = z.object({
  workspace_id: z.string(),
  replies: z.object({
    threads: z.number(),
    unavailable: z.number(),
    failed: z.number().optional().default(0),
    messages: z.number(),
  }),
});
const sweepSchema = z.object({
  sweep: z.object({
    conversations: z.number(),
    ok: z.number(),
    unsupported: z.number(),
    errors: z.number(),
    hits: z.number(),
    pages: z.number(),
  }),
});
const sendReceiptSchema = z.object({
  team_id: z.string().min(1),
  self_id: z.string().min(1),
  conversation_id: z.string().min(1),
  thread_ts: z.string().nullable(),
  ts: z.string().regex(/^\d{1,12}\.\d{1,6}$/),
  client_message_id: z.string().uuid(),
});
const sendOutcomeSchema = z.object({
  send: z.discriminatedUnion('state', [
    z.object({ state: z.literal('acknowledged'), receipt: sendReceiptSchema }),
    z.object({
      state: z.literal('rejected'),
      code: z.string().regex(SLACK_ERROR_CODE),
      retry_after: z.number().int().optional(),
    }),
    z.object({ state: z.literal('uncertain'), code: z.string().regex(SLACK_ERROR_CODE) }),
  ]),
});
const sendStatusSchema = z.object({
  send_status: z.discriminatedUnion('state', [
    z.object({ state: z.literal('confirmed'), receipt: sendReceiptSchema }),
    z.object({ state: z.literal('not-found') }),
    z.object({ state: z.literal('unavailable'), code: z.string().regex(SLACK_ERROR_CODE) }),
  ]),
});
function toSendReceipt(raw: z.infer<typeof sendReceiptSchema>) {
  return {
    teamId: raw.team_id,
    selfId: raw.self_id,
    conversationId: raw.conversation_id,
    threadTs: raw.thread_ts,
    ts: raw.ts,
    clientMessageId: raw.client_message_id,
  };
}

// ─── reactions (brief-v0.2.9) ──────────────────────────────────────────────

/** One reaction request: the user's own `name` on one message, by its conversation and timestamp. */
export interface SlackReactionRequest {
  teamId: string;
  selfId: string;
  conversationId: string;
  messageTs: string;
  /** A standard or custom Slack name, with an optional `::skin-tone-N`; never colons around it. */
  name: string;
  action: 'add' | 'remove';
  requestId: string;
  authorizationId: string;
}
/**
 * What the helper reports for a reaction. `confirmed` carries the state of its mirror row after the read-back:
 * `fresh` (it holds Slack's reactions now), `absent` (the store holds no such row) or `stale` (the read-back or the
 * mirror write failed). `rejected` is a definite non-dispatch or refusal: a Slack code (snake_case) or a code of the
 * helper or of Brief before dispatch (kebab-case). `retryAfter` is in seconds. `uncertain`: the write may have reached
 * Slack.
 */
export type SlackReactionOutcome =
  | { state: 'confirmed'; mirror: 'fresh' | 'absent' | 'stale' }
  | { state: 'rejected'; code: string; retryAfter?: number }
  | { state: 'uncertain' };
/** The read of one message's reactions into the mirror: `read` with the mirror's state, or `unavailable`. */
export type SlackReactionStatus = { state: 'read'; mirror: 'fresh' | 'absent' } | { state: 'unavailable' };

const REACTION_ID = /^[A-Z0-9]{2,40}$/;
const REACTION_TS = /^\d{1,12}\.\d{1,6}$/;
/** The fork's name rule: letters of any script, digits, `_ + - ' .`, at most 100, and an optional skin tone. */
const REACTION_NAME = /^[\p{L}\p{M}\p{N}_+\-'.]{1,100}(?:::skin-tone-[2-6])?$/u;
/** The fork's UUID rule (the send path's): versions 1 to 8, the RFC variant. */
const REACTION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** A helper or pre-dispatch code: kebab-case, never text. */
const HELPER_CODE = /^[a-z][a-z0-9-]{0,63}$/;
const reactionOutcomeSchema = z.object({
  react: z.discriminatedUnion('state', [
    z.object({ state: z.literal('confirmed'), mirror: z.enum(['fresh', 'absent', 'stale']) }),
    z.object({
      state: z.literal('rejected'),
      code: z.string().regex(SLACK_ERROR_CODE),
      retry_after: z.number().int().nonnegative().optional(),
    }),
    z.object({ state: z.literal('uncertain') }),
  ]),
});
const reactionStatusSchema = z.object({
  reaction_status: z.discriminatedUnion('state', [
    z.object({ state: z.literal('read'), mirror: z.enum(['fresh', 'absent']) }),
    z.object({ state: z.literal('unavailable') }),
  ]),
});
function validReactionRequest(r: SlackReactionRequest): boolean {
  return (
    REACTION_ID.test(r.teamId) &&
    REACTION_ID.test(r.selfId) &&
    REACTION_ID.test(r.conversationId) &&
    REACTION_TS.test(r.messageTs) &&
    REACTION_NAME.test(r.name) &&
    (r.action === 'add' || r.action === 'remove') &&
    REACTION_UUID.test(r.requestId) &&
    REACTION_UUID.test(r.authorizationId)
  );
}
function reactionStdin(r: SlackReactionRequest): string {
  return JSON.stringify({
    team_id: r.teamId,
    self_id: r.selfId,
    conversation_id: r.conversationId,
    message_ts: r.messageTs,
    name: r.name,
    action: r.action,
    request_id: r.requestId,
    authorization_id: r.authorizationId,
  });
}
/**
 * Whether the store was written by a helper that has the reaction commands (extension 7 or later). A missing store,
 * one Brief cannot read, or an older one (the Windows build's 5) has none: nothing is sent and no process starts.
 */
export function slackStoreHasReactions(storeDir: string): boolean {
  try {
    const reader = SlackStoreReader.open(storeDir);
    try {
      return reader.extVersion >= SLACK_REACTIONS_EXT_VERSION;
    } finally {
      reader.close();
    }
  } catch {
    return false;
  }
}

const emojiListSchema = z.object({ emoji: z.object({ listed: z.number().int().nonnegative() }) });
const emojiFetchSchema = z.object({ emoji_fetch: z.object({ yielded: z.boolean() }) });
/** What the helper reports for one emoji image: a fixed set, never free text. */
export type SlackEmojiOutcome = 'ok' | 'too-large' | 'http-error' | 'redirect-refused' | 'unreachable' | 'not-listed';
/** One `emoji_image` line. `file` is the staged file's name (the sha256 of the image address), only for `ok`. */
export interface SlackEmojiFetchLine {
  name: string;
  outcome: SlackEmojiOutcome;
  file?: string;
}
const emojiImageSchema = z.object({
  emoji_image: z
    .object({
      name: z.string().min(1).max(400),
      outcome: z.enum(['ok', 'too-large', 'http-error', 'redirect-refused', 'unreachable', 'not-listed']),
      file: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
    })
    .refine((l) => (l.outcome === 'ok') === (l.file !== undefined)),
});

/** One walk of the followed-threads view: `reached` is false when it stopped at its page cap. */
export interface SlackThreadsResult {
  pages: number;
  threads: number;
  newestLatestReply: string;
  reached: boolean;
}
/** One thread whose replies to read, from `since` ('' = the whole thread). */
export interface SlackThreadTarget {
  conversation: string;
  thread_ts: string;
  since: string;
}
/** One conversation to sweep for thread replies newer than `after_ts` ('' = the helper's default span). */
export interface SlackSweepTarget {
  conversation: string;
  after_ts: string;
}

/** One conversation for a walk: its Slack id and the oldest timestamp to reach ('' = the helper's own resume point). */
/**
 * One conversation for a walk: its Slack id, the oldest timestamp to reach
 * ('' = the helper's own resume point) and, to continue a walk cut short, an
 * exclusive upper bound: the walk goes from `until` down to `since`.
 */
export interface SlackWalkTarget {
  id: string;
  since: string;
  until?: string;
}

/**
 * A walk's progress: `conversation` when one conversation is complete (or
 * `unavailable`), `page` for each page of one being walked (its heartbeat),
 * `users` for the profile refresh. Other phases are not reported.
 */
export interface SlackSyncProgress {
  phase: 'conversation' | 'page' | 'users';
  done: number;
  total: number;
  conversationId?: string;
  unavailable?: boolean;
  messages?: number;
}

/** Requests per minute per class (D119); Brief passes them on every run. */
export interface SlackPace {
  history: number;
  files: number;
  search: number;
  meta: number;
}

// ─── spawning ──────────────────────────────────────────────────────────────

export type SlacrawlSpawnFn = (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface SlackSession {
  token: string;
  cookie: string;
}

export interface SlacrawlClientOptions {
  readYieldFile?: string;
  binaryPath: string;
  /** The workspace's Brief-owned store directory (`<userData>/slack/stores/<storeId>`). */
  storeDir: string;
  /** The workspace session; absent only for an offline command (the local erase), which never receives one. */
  session?: SlackSession;
  spawnFn?: SlacrawlSpawnFn;
  /** Base environment to take PATH/TMPDIR/LANG from; defaults to process.env. */
  baseEnv?: NodeJS.ProcessEnv;
  /** The proxy main resolved for https://slack.com, as a URL (`http://host:port`); undefined = direct. */
  proxy?: string;
  /** Kill a child that emits nothing for this long (default 120 s); 0 disables. */
  stallMs?: number;
  /** Dev fixture knobs (`SLACRAWL_STUB_*` keys only; anything else is dropped). */
  fixtureEnv?: Record<string, string>;
}

export interface RunOptions {
  signal?: AbortSignal;
  onEvent?: (event: SlacrawlEvent) => void;
  stallMs?: number;
  yieldFile?: string;
}

const MAX_EVENT_LINE = 1024 * 1024;

export class SlacrawlClient {
  private readonly readYieldFile: string | undefined;
  private readonly binaryPath: string;
  readonly storeDir: string;
  private readonly session: SlackSession | undefined;
  private readonly spawnFn: SlacrawlSpawnFn;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly proxy: string | undefined;
  private readonly stallMs: number;
  private readonly fixtureEnv: Record<string, string>;

  constructor(opts: SlacrawlClientOptions) {
    this.readYieldFile = opts.readYieldFile;
    this.binaryPath = opts.binaryPath;
    this.storeDir = opts.storeDir;
    this.session = opts.session;
    this.spawnFn = opts.spawnFn ?? ((file, args, options) => nodeSpawn(file, [...args], options));
    this.baseEnv = opts.baseEnv ?? process.env;
    this.proxy = opts.proxy && /^https?:\/\/[^\s/]+\/?$/.test(opts.proxy) ? opts.proxy : undefined;
    this.stallMs = opts.stallMs ?? 120_000;
    this.fixtureEnv = Object.fromEntries(
      Object.entries(opts.fixtureEnv ?? {}).filter(([k]) => /^SLACRAWL_STUB_[A-Z_]+$/.test(k)),
    );
  }

  /** The store's database file. */
  get dbPath(): string {
    return join(this.storeDir, 'slacrawl.db');
  }

  /**
   * The child's whole environment: PATH/TMPDIR/LANG, a HOME inside the store, the session, the proxy. An offline
   * command (the local erase) gets neither the session nor the proxy: it has nothing to say to Slack.
   */
  childEnv(offline = false, session = !offline): NodeJS.ProcessEnv {
    return {
      PATH: this.baseEnv.PATH ?? '/usr/bin:/bin',
      HOME: join(this.storeDir, '.home'),
      ...(this.baseEnv.TMPDIR ? { TMPDIR: this.baseEnv.TMPDIR } : {}),
      LANG: this.baseEnv.LANG ?? 'en_US.UTF-8',
      NO_COLOR: '1',
      ...(!session || !this.session ? {} : { SLACK_TOKEN: this.session.token, SLACK_COOKIE: this.session.cookie }),
      ...(this.proxy && !offline ? { HTTPS_PROXY: this.proxy } : {}),
      ...this.fixtureEnv,
    };
  }

  /** Which workspace and user the session belongs to. */
  async authTest(opts: RunOptions = {}): Promise<SlackAuth> {
    const done = authSchema.safeParse(await this.run(build('authTest'), opts));
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    const d = done.data;
    return {
      teamId: d.team_id,
      team: d.team,
      userId: d.user_id,
      user: d.user,
      url: d.url,
      enterpriseId: d.enterprise_id,
    };
  }

  /** End Brief's own session on Slack (best effort at Disconnect). */
  async authSignout(opts: RunOptions = {}): Promise<void> {
    await this.run(build('authSignout'), opts);
  }

  /**
   * Delete from Brief (erase-helper-cached-records): erase one message from this workspace's own store and suppress
   * its identity there against later reads, offline. Resolves only when the helper re-read its store and nothing of
   * the message remains (`erased: false` = it was already absent, and is suppressed all the same).
   */
  async eraseMessage(
    target: { teamId: string; conversationId: string; ts: string },
    opts: RunOptions = {},
  ): Promise<{ erased: boolean; checkpoint: 'truncated' | 'busy' }> {
    const argv = build('eraseMessage', {
      db: this.dbPath,
      team: target.teamId,
      conversation: target.conversationId,
      ts: target.ts,
    });
    // The first erase on a store rebuilds its search index and vacuums it once (secure delete over pages older writes
    // left behind), silently and in time proportional to the store: no stall check, a 30-minute deadline instead.
    const done = eraseSchema.safeParse(
      await this.run(argv, { ...opts, stallMs: opts.stallMs ?? 0, deadlineMs: ERASE_DEADLINE_MS }),
    );
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    return { erased: done.data.erase.erased, checkpoint: done.data.erase.checkpoint };
  }

  /** Read the catalog, sections and prefs (client.userBoot, users.channelSections.list). */
  async boot(pace: SlackPace, opts: CatalogRunOptions = {}): Promise<SlackBootSummary> {
    const done = bootSchema.safeParse(
      await this.run(build('boot', { db: this.dbPath, rpmMeta: String(pace.meta) }), withCatalogProgress(opts)),
    );
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    return done.data.boot;
  }

  /** Read client.counts into the store. */
  async counts(pace: SlackPace, opts: CatalogRunOptions = {}): Promise<{ conversations: number; unread: number }> {
    const done = countsSchema.safeParse(
      await this.run(build('counts', { db: this.dbPath, rpmMeta: String(pace.meta) }), withCatalogProgress(opts)),
    );
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    return done.data.counts;
  }

  /** Search the user's own messages and mentions over a year, for the channel picker. */
  async suggest(
    pace: SlackPace,
    opts: CatalogRunOptions = {},
  ): Promise<{ fromMeTotal: number; mentionsTotal: number; conversations: number }> {
    const done = suggestSchema.safeParse(
      await this.run(
        build('suggest', { db: this.dbPath, rpmSearch: String(pace.search), rpmMeta: String(pace.meta) }),
        withCatalogProgress(opts),
      ),
    );
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    const s = done.data.suggest;
    return { fromMeTotal: s.from_me_total, mentionsTotal: s.mentions_total, conversations: s.conversations };
  }

  /**
   * Walk the named conversations. `conversationsFile` is a JSON list of
   * SlackWalkTarget the caller wrote inside the store directory. A
   * conversation Slack refused is told to `onConversationError` and the walk
   * goes on; a thread Slack refused inside a walk (brief-v0.2.4; an older
   * helper ends the conversation instead) is told to `onThreadError` and the
   * conversation's walk goes on. A malformed refusal event fails the run as
   * malformed output.
   */
  async sync(
    conversationsFile: string,
    pace: SlackPace,
    opts: RunOptions & {
      onProgress?: (p: SlackSyncProgress) => void;
      onConversationError?: (e: SlackConversationError) => void;
      onThreadError?: (e: SlackThreadError) => void;
    } = {},
  ): Promise<{ workspaceId: string; conversations: number; yielded?: boolean }> {
    let malformed = false;
    const onEvent = (e: SlacrawlEvent): void => {
      opts.onEvent?.(e);
      if (e.event === 'conversation_error') {
        const refused = conversationErrorSchema.safeParse(e);
        if (!refused.success) {
          malformed = true;
          return;
        }
        opts.onConversationError?.({ conversationId: refused.data.conversation_id, code: refused.data.code });
        return;
      }
      if (e.event === 'thread_error') {
        const refused = threadErrorSchema.safeParse(e);
        if (!refused.success) {
          malformed = true;
          return;
        }
        opts.onThreadError?.({
          conversationId: refused.data.conversation_id,
          threadTs: refused.data.thread_ts,
          code: refused.data.code,
        });
        return;
      }
      if (e.event !== 'progress' || !opts.onProgress) return;
      // A phase Brief does not know is never read as a finished conversation.
      if (e.phase !== 'users' && e.phase !== 'conversation' && e.phase !== 'page') return;
      opts.onProgress({
        phase: e.phase,
        done: typeof e.done === 'number' ? e.done : 0,
        total: typeof e.total === 'number' ? e.total : 0,
        ...(typeof e.conversation_id === 'string' ? { conversationId: e.conversation_id } : {}),
        ...(e.unavailable === true ? { unavailable: true } : {}),
        ...(typeof e.messages === 'number' ? { messages: e.messages } : {}),
      });
    };
    const result = await this.run(
      build(opts.yieldFile ? 'syncYield' : 'sync', {
        db: this.dbPath,
        file: conversationsFile,
        rpmHistory: String(pace.history),
        rpmMeta: String(pace.meta),
        yieldFile: opts.yieldFile,
      }),
      { ...opts, onEvent },
    );
    if (result.event === 'yielded')
      return {
        workspaceId: typeof result.workspace_id === 'string' ? result.workspace_id : '',
        conversations: 0,
        yielded: true,
      };
    const done = syncSchema.safeParse(result);
    if (!done.success || malformed) throw new SlacrawlError('slack-helper-malformed');
    return { workspaceId: done.data.workspace_id, conversations: done.data.conversations };
  }

  /**
   * Read the followed-threads view (subscriptions.thread.getView) into
   * brief_threads, newest reply first, down to `untilTs` (null: up to the
   * helper's page cap).
   */
  async threads(
    untilTs: string | null,
    pace: SlackPace,
    opts: RunOptions = {},
  ): Promise<SlackThreadsResult & { yielded?: boolean }> {
    const argv = untilTs
      ? build(opts.yieldFile ? 'threadsUntilYield' : 'threadsUntil', {
          db: this.dbPath,
          ts: untilTs,
          rpmMeta: String(pace.meta),
          yieldFile: opts.yieldFile,
        })
      : build(opts.yieldFile ? 'threadsYield' : 'threads', {
          db: this.dbPath,
          rpmMeta: String(pace.meta),
          yieldFile: opts.yieldFile,
        });
    const result = await this.run(argv, opts);
    if (result.event === 'yielded')
      return { pages: 0, threads: 0, newestLatestReply: '', reached: false, yielded: true };
    const done = threadsSchema.safeParse(result);
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    const t = done.data.threads;
    return { pages: t.pages, threads: t.threads, newestLatestReply: t.newest_latest_reply, reached: t.reached };
  }

  /**
   * Read the replies of named threads (conversations.replies) into the store's
   * messages. `threadsFile` is a JSON list of SlackThreadTarget the caller
   * wrote inside the store directory. A thread Slack refused is told to
   * `onThreadError` and the read goes on.
   */
  async replies(
    threadsFile: string,
    pace: SlackPace,
    opts: RunOptions & { onThreadError?: (e: SlackThreadError) => void } = {},
  ): Promise<{ threads: number; unavailable: number; failed: number; messages: number; yielded?: boolean }> {
    let malformed = false;
    const onEvent = (e: SlacrawlEvent): void => {
      opts.onEvent?.(e);
      if (e.event !== 'thread_error') return;
      const refused = threadErrorSchema.safeParse(e);
      if (!refused.success) {
        malformed = true;
        return;
      }
      opts.onThreadError?.({
        conversationId: refused.data.conversation_id,
        threadTs: refused.data.thread_ts,
        code: refused.data.code,
      });
    };
    const result = await this.run(
      build(opts.yieldFile ? 'repliesYield' : 'replies', {
        db: this.dbPath,
        file: threadsFile,
        rpmHistory: String(pace.history),
        rpmMeta: String(pace.meta),
        yieldFile: opts.yieldFile,
      }),
      { ...opts, onEvent },
    );
    if (result.event === 'yielded') return { threads: 0, unavailable: 0, failed: 0, messages: 0, yielded: true };
    const done = repliesSchema.safeParse(result);
    if (!done.success || malformed) throw new SlacrawlError('slack-helper-malformed');
    return done.data.replies;
  }

  /**
   * Search each named conversation for thread replies (`is:thread in:<it>
   * after:`) into brief_sweep_hits and brief_sweep_state. `conversationsFile`
   * is a JSON list of SlackSweepTarget the caller wrote inside the store.
   */
  async sweep(
    conversationsFile: string,
    pace: SlackPace,
    opts: RunOptions = {},
  ): Promise<{
    conversations: number;
    ok: number;
    unsupported: number;
    errors: number;
    hits: number;
    yielded?: boolean;
  }> {
    const result = await this.run(
      build(opts.yieldFile ? 'sweepYield' : 'sweep', {
        db: this.dbPath,
        file: conversationsFile,
        rpmSearch: String(pace.search),
        yieldFile: opts.yieldFile,
      }),
      opts,
    );
    if (result.event === 'yielded')
      return { conversations: 0, ok: 0, unsupported: 0, errors: 0, hits: 0, yielded: true };
    const done = sweepSchema.safeParse(result);
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    const r = done.data.sweep;
    return { conversations: r.conversations, ok: r.ok, unsupported: r.unsupported, errors: r.errors, hits: r.hits };
  }

  /** Dispatch one already-authorized immutable Slack text snapshot. */
  async sendText(input: SlackSendExecution, opts: RunOptions = {}): Promise<SlackSendOutcome> {
    const stdin = JSON.stringify({
      team_id: input.teamId,
      self_id: input.selfId,
      conversation_id: input.nativeConversationId,
      thread_ts: input.parentId,
      attempt_id: input.id,
      client_message_id: input.clientMessageId,
      authorization_id: input.authorizationId,
      dispatched_at: input.dispatchedAt,
      payload_digest: input.payloadDigest,
      text: input.payload,
    });
    if (Buffer.byteLength(stdin) > SLACK_SEND_INPUT_BYTES || [...input.payload].length > 40_000) {
      throw new SlacrawlError('slack-command-refused');
    }
    const parsed = sendOutcomeSchema.safeParse(
      await this.run(build('send', { db: this.dbPath }), {
        ...opts,
        stdin,
        stallMs: SLACK_SEND_DEADLINE_MS,
        deadlineMs: SLACK_SEND_DEADLINE_MS,
      }),
    );
    if (!parsed.success) throw new SlacrawlError('slack-helper-malformed');
    const value = parsed.data.send;
    if (value.state === 'acknowledged') return { state: 'acknowledged', receipt: toSendReceipt(value.receipt) };
    if (value.state === 'rejected')
      return {
        state: 'rejected',
        code: value.code,
        ...(value.retry_after === undefined ? {} : { retryAfter: value.retry_after }),
      };
    return { state: 'uncertain', code: value.code };
  }

  /** Receipt-first exact-ID delivery check; a miss never authorizes another post. */
  async sendStatus(input: SlackDeliveryCheck, opts: RunOptions = {}): Promise<SlackDeliveryResult> {
    const stdin = JSON.stringify({
      team_id: input.teamId,
      self_id: input.selfId,
      conversation_id: input.conversationId,
      thread_ts: input.threadTs,
      client_message_id: input.clientMessageId,
      ts: input.ts,
      dispatched_at: input.dispatchedAt,
      ...(input.hydrate ? { hydrate: true } : {}),
    });
    if (Buffer.byteLength(stdin) > SLACK_SEND_INPUT_BYTES) throw new SlacrawlError('slack-command-refused');
    const parsed = sendStatusSchema.safeParse(
      await this.run(build('sendStatus', { db: this.dbPath }), {
        ...opts,
        stdin,
        stallMs: SLACK_SEND_DEADLINE_MS,
        deadlineMs: SLACK_SEND_DEADLINE_MS,
      }),
    );
    if (!parsed.success) throw new SlacrawlError('slack-helper-malformed');
    const value = parsed.data.send_status;
    if (value.state === 'confirmed') return { state: 'confirmed', receipt: toSendReceipt(value.receipt) };
    if (value.state === 'not-found') return { state: 'not-found' };
    return { state: 'unavailable', code: value.code };
  }

  /**
   * The user's own reaction on one message (add-emoji-reactions-and-picker D3): one write, then the helper reads the
   * message's reactions back into its mirror row. Never throws for the helper's answer: a refusal before any process
   * (a store without the commands, a malformed request), an error event (always before dispatch) and Slack's refusal
   * are `rejected`; a run that fails or answers malformed output after it started is `uncertain`, because the write
   * may have reached Slack. Nothing here repeats the write.
   */
  async react(input: SlackReactionRequest, opts: RunOptions = {}): Promise<SlackReactionOutcome> {
    if (!slackStoreHasReactions(this.storeDir)) return { state: 'rejected', code: 'reactions-unsupported' };
    if (!validReactionRequest(input)) return { state: 'rejected', code: 'usage' };
    let refused: string | undefined;
    let done: Record<string, unknown>;
    try {
      done = await this.run(build('react', { db: this.dbPath }), {
        ...opts,
        onEvent: (e) => {
          if (e.event === 'error' && typeof e.code === 'string') refused = e.code;
          opts.onEvent?.(e);
        },
        stdin: reactionStdin(input),
        stallMs: SLACK_SEND_DEADLINE_MS,
        deadlineMs: SLACK_SEND_DEADLINE_MS,
      });
    } catch (e) {
      if (refused !== undefined && HELPER_CODE.test(refused)) return { state: 'rejected', code: refused };
      // No process started: nothing was sent.
      if (e instanceof SlacrawlError && e.code === 'slack-helper-missing')
        return { state: 'rejected', code: 'helper-missing' };
      return { state: 'uncertain' };
    }
    const parsed = reactionOutcomeSchema.safeParse(done);
    if (!parsed.success) return { state: 'uncertain' };
    const value = parsed.data.react;
    if (value.state === 'rejected')
      return {
        state: 'rejected',
        code: value.code,
        ...(value.retry_after === undefined ? {} : { retryAfter: value.retry_after }),
      };
    return value;
  }

  /**
   * Read one message's current reactions into the mirror row, with no write method. Any failure, before or during
   * the run, is `unavailable`: the caller keeps the request not confirmed and reads again later.
   */
  async reactionStatus(input: SlackReactionRequest, opts: RunOptions = {}): Promise<SlackReactionStatus> {
    if (!slackStoreHasReactions(this.storeDir) || !validReactionRequest(input)) return { state: 'unavailable' };
    try {
      const parsed = reactionStatusSchema.safeParse(
        await this.run(build('reactionStatus', { db: this.dbPath }), {
          ...opts,
          stdin: reactionStdin(input),
          stallMs: SLACK_SEND_DEADLINE_MS,
          deadlineMs: SLACK_SEND_DEADLINE_MS,
        }),
      );
      return parsed.success ? parsed.data.reaction_status : { state: 'unavailable' };
    } catch {
      return { state: 'unavailable' };
    }
  }

  /** Download one file to a Brief-chosen absolute path. */
  async filesFetch(
    fileId: string,
    outputPath: string,
    pace: SlackPace,
    opts: RunOptions = {},
  ): Promise<{ size: number; sha256: string }> {
    const done = fileSchema.safeParse(
      await this.run(build('filesFetch', { db: this.dbPath, fileId, out: outputPath, rpmFiles: String(pace.files) }), {
        ...opts,
        stallMs: opts.stallMs ?? 0,
      }),
    );
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    return { size: done.data.file.size, sha256: done.data.file.sha256 };
  }

  /** Read the workspace's custom emoji list (emoji.list) into the store's brief_emoji. */
  async emojiList(pace: SlackPace, opts: RunOptions = {}): Promise<{ listed: number }> {
    const done = emojiListSchema.safeParse(
      await this.run(build('emoji', { db: this.dbPath, rpmMeta: String(pace.meta) }), opts),
    );
    if (!done.success) throw new SlacrawlError('slack-helper-malformed');
    return { listed: done.data.emoji.listed };
  }

  /**
   * Download the images of the emoji named in `namesFile` (a JSON list the caller wrote inside the store directory)
   * into `outDir`. The helper takes each address from its own store, sends no session, and stops after the image in
   * flight when `yieldFile` appears. The staged bytes are untrusted: the caller verifies each before it keeps one.
   */
  async emojiFetch(
    namesFile: string,
    outDir: string,
    yieldFile: string,
    opts: RunOptions & { onImage?: (line: SlackEmojiFetchLine) => void } = {},
  ): Promise<{ yielded: boolean }> {
    let malformed = false;
    const onEvent = (e: SlacrawlEvent): void => {
      opts.onEvent?.(e);
      if (e.event !== 'emoji_image') return;
      const line = emojiImageSchema.safeParse(e);
      if (!line.success) {
        malformed = true;
        return;
      }
      const { name, outcome, file } = line.data.emoji_image;
      opts.onImage?.({ name, outcome, ...(file === undefined ? {} : { file }) });
    };
    const result = await this.run(build('emojiFetch', { db: this.dbPath, out: outDir, file: namesFile, yieldFile }), {
      ...opts,
      onEvent,
    });
    const done = emojiFetchSchema.safeParse(result);
    if (!done.success || malformed) throw new SlacrawlError('slack-helper-malformed');
    return { yielded: done.data.emoji_fetch.yielded };
  }

  // ─── internals ───────────────────────────────────────────────────────────

  /** Runs one command; resolves with the `done` event, rejects with a SlacrawlError. */
  private run(
    argv: string[],
    opts: RunOptions & { stdin?: string; deadlineMs?: number },
  ): Promise<Record<string, unknown>> {
    if (
      this.readYieldFile &&
      ['boot', 'counts', 'suggest', 'sync', 'threads', 'replies', 'sweep'].includes(argv[1] ?? '') &&
      !argv.includes('--yield-file')
    )
      argv = [...argv, '--yield-file', this.readYieldFile];
    assertAllowed(argv);
    const stallMs = opts.stallMs ?? this.stallMs;
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new SlacrawlError('slack-cancelled'));
        return;
      }
      let child: ChildProcess;
      try {
        child = this.spawnFn(this.binaryPath, argv, {
          // emoji-fetch asks a public image host: it gets the proxy and no session.
          env: this.childEnv(argv[1] === 'erase-message', argv[1] !== 'erase-message' && argv[1] !== 'emoji-fetch'),
          stdio: [opts.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
      } catch {
        reject(new SlacrawlError('slack-helper-missing'));
        return;
      }
      let done: Record<string, unknown> | undefined;
      let errorCode: SlacrawlErrorCode | undefined;
      let failure: SlacrawlError | undefined;
      let settled = false;
      let stall: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const deadline = opts.deadlineMs
        ? setTimeout(() => stop(new SlacrawlError('slack-helper-stalled')), opts.deadlineMs)
        : undefined;
      deadline?.unref?.();
      const stop = (err: SlacrawlError): void => {
        failure ??= err;
        child.kill('SIGTERM');
        killTimer ??= setTimeout(() => child.kill('SIGKILL'), 2000);
        killTimer.unref?.();
      };
      const arm = (): void => {
        if (!stallMs) return;
        if (stall) clearTimeout(stall);
        stall = setTimeout(() => stop(new SlacrawlError('slack-helper-stalled')), stallMs);
        stall.unref?.();
      };
      const onAbort = (): void => stop(new SlacrawlError('slack-cancelled'));
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      arm();
      if (opts.stdin !== undefined) {
        if (!child.stdin) {
          stop(new SlacrawlError('slack-helper-failed'));
        } else {
          child.stdin.on('error', () => stop(new SlacrawlError('slack-helper-failed')));
          child.stdin.end(opts.stdin);
        }
      }
      if (child.stdout) {
        onLines(
          child.stdout,
          (line) => {
            arm();
            const trimmed = line.trim();
            if (!trimmed) return;
            let event: SlacrawlEvent;
            try {
              event = eventSchema.parse(JSON.parse(trimmed));
            } catch {
              stop(new SlacrawlError('slack-helper-malformed'));
              return;
            }
            if (event.event === 'done') done = event;
            if (event.event === 'yielded') done = event;
            if (event.event === 'error') errorCode = classifyHelperCode(event.code);
            try {
              opts.onEvent?.(event);
            } catch {
              /* a listener never breaks the run */
            }
          },
          { maxLine: MAX_EVENT_LINE, onOverflow: () => stop(new SlacrawlError('slack-helper-malformed')) },
        );
      }
      // stderr carries nothing Brief reads (a Go panic at most); it is drained, never logged.
      child.stderr?.on('data', () => arm());
      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        if (stall) clearTimeout(stall);
        if (killTimer) clearTimeout(killTimer);
        if (deadline) clearTimeout(deadline);
        opts.signal?.removeEventListener('abort', onAbort);
        if (failure) {
          reject(failure);
          return;
        }
        if (errorCode) {
          reject(errorCode === 'slack-invalid-auth' ? new SlackSessionLostError() : new SlacrawlError(errorCode));
          return;
        }
        if (code !== 0 || !done) {
          reject(new SlacrawlError(code === 0 ? 'slack-helper-malformed' : 'slack-helper-failed'));
          return;
        }
        if (done.event === 'yielded' && argv[1] !== 'sync') reject(new SlackReadYieldedError());
        else resolve(done);
      };
      child.once('error', (err: NodeJS.ErrnoException) => {
        failure ??= new SlacrawlError(
          err.code === 'ENOENT' || err.code === 'EACCES' ? 'slack-helper-missing' : 'slack-helper-failed',
        );
        finish(null);
      });
      child.once('close', (code) => finish(code));
    });
  }
}
