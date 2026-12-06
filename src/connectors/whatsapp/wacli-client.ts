/**
 * WacliClient — the ONE owner of spawning the pinned wacli helper
 * (add-whatsapp-source). Pure Node: main uses it for pairing and unlinking,
 * the backfill worker for sync, older history and media downloads.
 *
 *   Brief ──spawn(wacli --store <private store> <allowed command>)──────────▶ wacli
 *          ◀── stderr: NDJSON lifecycle events ({event, data, ts}) ────────┘
 *          ◀── stdout: one JSON envelope ({success, data, error}) with --json
 *
 * ── The command boundary ──────────────────────────────────────────────────
 * wacli can send, react, edit, delete, mark read, change presence and manage
 * groups. Seven acquisition shapes and three narrow Brief send shapes are
 * built from separate allowlists. There is no generic run(args): a
 * command outside the list cannot be expressed, and `assertAllowed` refuses
 * any argv that is not one of the pinned shapes before a process starts.
 *
 * ── The environment ───────────────────────────────────────────────────────
 * The child gets a minimal env. HOME points inside the Brief-owned store, so
 * wacli's default ~/.wacli/config.yaml resolves there and the user's own
 * wacli store is never read or written. No ANTHROPIC_API_KEY, LLM key or
 * OAuth secret reaches it. WACLI_DEVICE_LABEL names the linked device
 * "Brief" on the phone's Linked devices screen.
 *
 * ── Framing ───────────────────────────────────────────────────────────────
 * Events are split with src/shared/node/lines.ts on '\n' only, never
 * node:readline (a U+2028 inside a chat name must not split an event).
 *
 * ── What never leaves this module ─────────────────────────────────────────
 * Pairing codes are handed to the caller's `onEvent` and nowhere else. Error
 * messages carry codes, never helper stderr text, message text or JIDs.
 */
import { spawnOwned as nodeSpawn } from '../../shared/node/ownedProcess';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { join } from 'node:path';
import { z } from 'zod';
import { onLines } from '../../shared/node/lines.js';
import {
  serializeBriefRequest,
  digestBriefRequest,
  digestLegacyBriefFileRequest,
  isLegacyBriefFileRequest,
  parseBriefLegacyFileResult,
  parseBriefRecipient,
  parseBriefResult,
  parseBriefStatus,
  type BriefSendRequest,
  type LegacyBriefFileRequest,
  type WhatsappHelperOutcome,
  type WhatsappOperationLookup,
  type WhatsappRecipientCheckInput,
  type WhatsappRecipientCheckResult,
} from './send-protocol.js';

export type WacliErrorCode =
  | 'whatsapp-helper-missing'
  | 'whatsapp-helper-failed'
  | 'whatsapp-helper-stalled'
  | 'whatsapp-helper-malformed'
  | 'whatsapp-store-locked'
  | 'whatsapp-unreachable'
  | 'whatsapp-link-lost'
  | 'whatsapp-not-linked'
  | 'whatsapp-passkey-required'
  | 'whatsapp-cancelled'
  | 'whatsapp-media-over-limit'
  | 'whatsapp-media-expired'
  | 'whatsapp-command-refused';

export class WacliError extends Error {
  constructor(
    readonly code: WacliErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'WacliError';
  }
}

/** WhatsApp revoked Brief's linked device (removed on the phone, or expired). */
export class WhatsappLinkLostError extends WacliError {
  constructor() {
    super('whatsapp-link-lost');
    this.name = 'WhatsappLinkLostError';
  }
}

/**
 * The pinned command shapes (wacli v0.19.0). `{chat}`, `{id}`, `{out}` and
 * `{requests}` are the only substitutions; a test pins this table.
 */
export const WACLI_COMMANDS = {
  pair: ['--events', 'auth', '--qr-format', 'text', '--idle-exit', '30s'],
  status: ['--read-only', '--json', 'auth', 'status'],
  logout: ['--json', '--timeout', '20s', 'auth', 'logout'],
  syncOnce: [
    '--events',
    '--json',
    'sync',
    '--once',
    '--presence-mode',
    'quiet',
    '--idle-exit',
    '30s',
    '--max-reconnect',
    '30s',
  ],
  historyBackfill: [
    '--events',
    '--json',
    'history',
    'backfill',
    '--chat',
    '{chat}',
    '--count',
    '500',
    '--requests',
    '{requests}',
    '--wait',
    '60s',
    '--idle-exit',
    '5s',
  ],
  // `--timeout` is WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS: wacli's 5-minute default cut off a large file on a slow link.
  mediaDownload: [
    '--read-only',
    '--json',
    '--timeout',
    '30m',
    'media',
    'download',
    '--chat',
    '{chat}',
    '--id',
    '{id}',
    '--output',
    '{out}',
  ],
  // Only for a message the user opened whose media expired off WhatsApp's servers: asks the user's own phone to re-upload it.
  mediaRetry: [
    '--events',
    '--json',
    '--timeout',
    '3m',
    '--lock-wait',
    '2m',
    'media',
    'retry',
    '--chat',
    '{chat}',
    '--before',
    '{before}',
    '--limit',
    '{limit}',
    '--wait',
    '30s',
  ],
} as const satisfies Record<string, readonly string[]>;
const BRIEF_COMMANDS = {
  recipientCheck: ['brief', 'recipient-check'],
  execute: ['brief', 'execute'],
  operationStatus: ['--read-only', 'brief', 'operation-status'],
  // brief-v0.19.0.5 (erase-helper-cached-records): Delete from Brief erases one message from the account's own store,
  // offline, and suppresses its identity there against later sync and history.
  eraseMessage: ['--lock-wait', '30s', 'brief', 'erase-message'],
} as const;
type BriefCommand = keyof typeof BRIEF_COMMANDS;
export type WacliCommand = keyof typeof WACLI_COMMANDS;

/**
 * Whether the helper pinned for this platform has the `brief execute` kind `reaction` (add-emoji-reactions-and-picker
 * D4). The macOS pin is brief-v0.19.0.6. The Windows ARM64 artifact in wacli.lock.json stays the brief-v0.19.0.5
 * source build, which refuses the kind, so reactions are unavailable there; reading and sending do not change.
 */
export function wacliSupportsReactions(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

/** WhatsApp caps a companion download at this size (wacli `media download`). */
export const WACLI_MEDIA_LIMIT_BYTES = 100 * 1024 * 1024;
/**
 * The `--timeout` pinned on `media download`: a whole 100 MiB file at about
 * 470 kbit/s. In `--read-only` mode wacli holds the file in memory and writes
 * nothing until it is complete, so this, not Brief's watcher, bounds a slow one.
 */
export const WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
/** stderr bounds: one event line, and the events a run keeps (stdout has its own 4 MiB cap). */
const MAX_EVENT_LINE = 1024 * 1024;
const MAX_EVENTS = 256;
/** `history backfill --requests` upper bound documented by wacli. */
export const WACLI_MAX_HISTORY_REQUESTS = 100;

const PLACEHOLDER = /^\{(chat|id|out|requests|before|limit)\}$/;
type Placeholder = 'chat' | 'id' | 'out' | 'requests' | 'before' | 'limit';
/** Values with a fixed form are checked by form, not only for a leading dash. */
const FORMS: Partial<Record<Placeholder, RegExp>> = {
  before: /^\d{4}-\d{2}-\d{2}$/,
  limit: /^[1-9]\d{0,2}$/,
  requests: /^[1-9]\d{0,2}$/,
};

/**
 * Refuse any argv that is not `--store <dir>` plus one pinned shape with its
 * placeholders filled. The builders below only produce allowed argv; this is
 * the belt to their braces, and what the allowlist test exercises.
 */
export function assertAllowed(argv: readonly string[]): WacliCommand | BriefCommand {
  if (argv[0] !== '--store' || !argv[1]) throw new WacliError('whatsapp-command-refused');
  const rest = argv.slice(2);
  for (const [name, shape] of Object.entries(BRIEF_COMMANDS) as Array<[BriefCommand, readonly string[]]>) {
    if (shape.length === rest.length && shape.every((part, i) => part === rest[i])) return name;
  }
  for (const [name, shape] of Object.entries(WACLI_COMMANDS) as Array<[WacliCommand, readonly string[]]>) {
    if (shape.length !== rest.length) continue;
    if (
      shape.every((part, i) => {
        const m = PLACEHOLDER.exec(part),
          value = rest[i] ?? '';
        if (!m) return part === value;
        const form = FORMS[m[1] as Placeholder];
        return value.length > 0 && !value.startsWith('-') && (!form || form.test(value));
      })
    )
      return name;
  }
  throw new WacliError('whatsapp-command-refused');
}

function build(storeDir: string, command: WacliCommand, values: Partial<Record<Placeholder, string>> = {}): string[] {
  const argv = [
    '--store',
    storeDir,
    ...WACLI_COMMANDS[command].map((part) => {
      const m = PLACEHOLDER.exec(part);
      return m ? (values[m[1] as Placeholder] ?? '') : part;
    }),
  ];
  assertAllowed(argv);
  return argv;
}

// ─── events ────────────────────────────────────────────────────────────────

const eventSchema = z.object({
  event: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional(),
  ts: z.number().optional(),
});
export type WacliEvent = z.infer<typeof eventSchema>;

const eraseResultSchema = z
  .object({ erased: z.boolean(), remaining: z.literal(0), checkpoint: z.enum(['truncated', 'busy']) })
  .strict();

const envelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().nullable().optional(),
});

const mediaRetrySchema = z.object({
  outcomes: z
    .array(
      z.object({
        chat_jid: z.string(),
        msg_id: z.string(),
        status: z.enum(['recovered', 'not_on_phone', 'no_response', 'error']),
        path: z.string().optional(),
      }),
    )
    .nullable()
    .optional(),
});
/** One message's re-upload result; `not-requested` when wacli did not include it in the run. */
export interface WacliMediaRetryOutcome {
  status: 'recovered' | 'not_on_phone' | 'no_response' | 'error' | 'not-requested';
  path: string | null;
}

/** Classify a helper error text into a code. The text itself is never kept. */
export function classifyHelperError(message: string): WacliErrorCode {
  const m = message.toLowerCase();
  if (m.includes('store is locked') || m.includes('store locked')) return 'whatsapp-store-locked';
  if (m.includes('not authenticated') || m.includes('logged out') || m.includes('logged_out'))
    return 'whatsapp-not-linked';
  if (m.includes('passkey')) return 'whatsapp-passkey-required';
  if (m.includes('100 mib') || m.includes('too large') || m.includes('exceeds')) return 'whatsapp-media-over-limit';
  // WhatsApp's servers answer 403, 404 or 410 once a file's download link has lapsed (403 seen on a real account).
  if (
    /\b(403|404|410)\b/.test(m) ||
    m.includes('media not found') ||
    m.includes('no longer available') ||
    m.includes('expired')
  )
    return 'whatsapp-media-expired';
  if (
    m.includes('no such host') ||
    m.includes('network') ||
    m.includes('dial tcp') ||
    m.includes('timeout') ||
    m.includes('timed out') ||
    m.includes('connection refused') ||
    m.includes('websocket') ||
    m.includes('failed to connect')
  )
    return 'whatsapp-unreachable';
  return 'whatsapp-helper-failed';
}

// ─── spawning ──────────────────────────────────────────────────────────────

export type WacliSpawnFn = (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface WacliClientOptions {
  binaryPath: string;
  /** The account's Brief-owned store (`<userData>/whatsapp/stores/<storeId>`). */
  storeDir: string;
  spawnFn?: WacliSpawnFn;
  /** Base environment to take PATH/TMPDIR/LANG from; defaults to process.env. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Kill a child that emits nothing for this long (default 90 s); 0 disables. */
  stallMs?: number;
  /** Dev fixture knobs (`WACLI_STUB_*` keys only; anything else is dropped). */
  fixtureEnv?: Record<string, string>;
  /** The platform whose pinned helper runs; defaults to this process's. Tests set it. */
  platform?: NodeJS.Platform;
  ownership?: {
    acquire(
      storeDir: string,
      mode: 'exclusive' | 'passive',
      signal: AbortSignal,
      command: string,
    ): Promise<{
      recordLaunchIntent(): Promise<void>;
      bindChild(pid: number | undefined): Promise<void>;
      settle(): Promise<void>;
    }>;
  };
}

export interface RunOptions {
  signal?: AbortSignal;
  onEvent?: (event: WacliEvent) => void;
  stallMs?: number;
}

interface RunResult {
  code: number | null;
  stdout: string;
  /** A failed command's `{success:false,…}` envelope: wacli v0.19.0 writes it to stderr, not stdout. */
  stderrEnvelope?: string;
  events: WacliEvent[];
  errorEvent?: string;
  loggedOut: boolean;
}

export interface WacliStatus {
  authenticated: boolean;
  /** `<digits>@s.whatsapp.net`, the linked account (device suffix removed). */
  linkedJid?: string;
  linkedLid?: string;
  phone?: string;
}

export type HistoryStop = 'start-of-history' | 'no-older-messages' | 'no-messages-returned';
export interface HistoryResult {
  stop?: HistoryStop;
  requestsSent: number;
  messagesAdded: number;
}

export class WacliClient {
  private readonly binaryPath: string;
  readonly storeDir: string;
  private readonly spawnFn: WacliSpawnFn;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly stallMs: number;
  private readonly fixtureEnv: Record<string, string>;
  private readonly ownership: WacliClientOptions['ownership'];
  private readonly platform: NodeJS.Platform;

  constructor(opts: WacliClientOptions) {
    this.binaryPath = opts.binaryPath;
    this.storeDir = opts.storeDir;
    this.platform = opts.platform ?? process.platform;
    this.spawnFn = opts.spawnFn ?? ((file, args, options) => nodeSpawn(file, [...args], options));
    this.baseEnv = opts.baseEnv ?? process.env;
    this.stallMs = opts.stallMs ?? 90_000;
    this.ownership = opts.ownership;
    this.fixtureEnv = Object.fromEntries(
      Object.entries(opts.fixtureEnv ?? {}).filter(([k]) => /^WACLI_STUB_[A-Z_]+$/.test(k)),
    );
  }

  /** The child's whole environment. Nothing of Brief's own env beyond PATH/TMPDIR/LANG. */
  childEnv(): NodeJS.ProcessEnv {
    return {
      PATH: this.baseEnv.PATH ?? '/usr/bin:/bin',
      HOME: join(this.storeDir, '.home'),
      ...(this.baseEnv.TMPDIR ? { TMPDIR: this.baseEnv.TMPDIR } : {}),
      LANG: this.baseEnv.LANG ?? 'en_US.UTF-8',
      NO_COLOR: '1',
      WACLI_STORE_DIR: this.storeDir,
      WACLI_DEVICE_LABEL: 'Brief',
      ...this.fixtureEnv,
    };
  }

  /** Pair this store (`auth`): streams `qr_code` and `connected` events; bootstrap sync runs until idle. */
  async pair(opts: RunOptions): Promise<void> {
    const res = await this.run(build(this.storeDir, 'pair'), { ...opts, stallMs: opts.stallMs ?? 0 });
    this.throwOnFailure(res);
  }

  /** Lock-free, offline read of whether the store is linked and to which number. */
  async status(opts: RunOptions = {}): Promise<WacliStatus> {
    const res = await this.run(build(this.storeDir, 'status'), opts);
    const data = this.envelope(res) as { authenticated?: unknown; linked_jid?: unknown; phone?: unknown } | null;
    if (!data || typeof data.authenticated !== 'boolean') throw new WacliError('whatsapp-helper-malformed');
    const linkedLid = (data as { linked_lid?: unknown }).linked_lid;
    if (
      linkedLid !== undefined &&
      (!data.authenticated ||
        typeof data.linked_jid !== 'string' ||
        !/^[1-9][0-9]{5,15}@s\.whatsapp\.net$/.test(data.linked_jid) ||
        typeof linkedLid !== 'string' ||
        !/^[0-9]+@lid$/.test(linkedLid))
    )
      throw new WacliError('whatsapp-helper-malformed');
    return {
      authenticated: data.authenticated,
      ...(typeof data.linked_jid === 'string' && data.linked_jid ? { linkedJid: data.linked_jid } : {}),
      ...(typeof linkedLid === 'string' ? { linkedLid } : {}),
      ...(typeof data.phone === 'string' && data.phone ? { phone: data.phone } : {}),
    };
  }

  /** Unlink the device on WhatsApp (best effort; the caller deletes the store either way). */
  async logout(opts: RunOptions = {}): Promise<void> {
    const res = await this.run(build(this.storeDir, 'logout'), opts);
    this.envelope(res);
  }

  /** One bounded sync: connect, drain what WhatsApp delivers, exit once idle. */
  async syncOnce(opts: RunOptions = {}): Promise<void> {
    const res = await this.run(build(this.storeDir, 'syncOnce'), opts);
    this.throwOnFailure(res);
  }

  /** Ask the phone for older messages of one chat. */
  async historyBackfill(chatJid: string, requests: number, opts: RunOptions = {}): Promise<HistoryResult> {
    const n = Math.max(1, Math.min(WACLI_MAX_HISTORY_REQUESTS, Math.trunc(requests)));
    const res = await this.run(build(this.storeDir, 'historyBackfill', { chat: chatJid, requests: String(n) }), opts);
    const data = this.envelope(res) as { requests_sent?: unknown; messages_added?: unknown } | null;
    let stop: HistoryStop | undefined;
    for (const e of res.events) {
      if (e.event !== 'backfill_stopped') continue;
      const reason = e.data?.reason;
      stop =
        reason === 'start_of_history_reached'
          ? 'start-of-history'
          : reason === 'no_older_messages_added'
            ? 'no-older-messages'
            : reason === 'no_messages_returned'
              ? 'no-messages-returned'
              : stop;
    }
    return {
      ...(stop ? { stop } : {}),
      requestsSent: typeof data?.requests_sent === 'number' ? data.requests_sent : 0,
      messagesAdded: typeof data?.messages_added === 'number' ? data.messages_added : 0,
    };
  }

  /** Download one attachment to a Brief-chosen path; takes no store lock. */
  async mediaDownload(chatJid: string, msgId: string, outputPath: string, opts: RunOptions = {}): Promise<void> {
    // Progress is watched on the output file by the caller, not on events.
    const res = await this.run(build(this.storeDir, 'mediaDownload', { chat: chatJid, id: msgId, out: outputPath }), {
      ...opts,
      stallMs: opts.stallMs ?? 0,
    });
    this.envelope(res);
  }

  /**
   * Ask the user's own phone to re-upload expired media (`media retry`), per a
   * WacliStoreReader.mediaRetryPlan, and return what happened to that message.
   * The recovered file's path is wacli's choice: the caller verifies it.
   */
  async mediaRetry(
    chatJid: string,
    msgId: string,
    plan: { before: string; limit: number },
    opts: RunOptions = {},
  ): Promise<WacliMediaRetryOutcome> {
    const res = await this.run(
      build(this.storeDir, 'mediaRetry', { chat: chatJid, before: plan.before, limit: String(plan.limit) }),
      { ...opts, stallMs: opts.stallMs ?? 0 },
    );
    const data = mediaRetrySchema.safeParse(this.envelope(res));
    if (!data.success) throw new WacliError('whatsapp-helper-malformed');
    const outcome = data.data.outcomes?.find((o) => o.chat_jid === chatJid && o.msg_id === msgId);
    return outcome ? { status: outcome.status, path: outcome.path ?? null } : { status: 'not-requested', path: null };
  }

  /** Private helper wire result; the caller maps it to safe domain fields. */
  async executeOperation(
    request: BriefSendRequest | LegacyBriefFileRequest,
    opts: RunOptions = {},
  ): Promise<WhatsappHelperOutcome> {
    // The pinned Windows helper has no reaction kind: refuse before any process (add-emoji-reactions-and-picker).
    if (request.kind === 'reaction' && !wacliSupportsReactions(this.platform))
      throw new WacliError('whatsapp-command-refused');
    if (isLegacyBriefFileRequest(request)) {
      const requestDigest = digestLegacyBriefFileRequest(request);
      const status = await this.operationStatus(
        {
          protocolVersion: request.protocolVersion,
          operationId: request.operationId,
          accountJid: request.accountJid,
          storeBinding: request.storeBinding,
        },
        opts,
      );
      if (status.requestDigest !== requestDigest) throw new WacliError('whatsapp-helper-malformed');
      const res = await this.run(
        ['--store', this.storeDir, ...BRIEF_COMMANDS.execute],
        opts,
        serializeBriefRequest({ ...request, requestDigest }) + '\n',
      );
      return this.parseBriefWire(res, (raw) => parseBriefLegacyFileResult(raw, request));
    }
    const body = { ...request, requestDigest: digestBriefRequest(request) };
    const res = await this.run(
      ['--store', this.storeDir, ...BRIEF_COMMANDS.execute],
      opts,
      serializeBriefRequest(body) + '\n',
    );
    return this.parseBriefWire(res, (raw) => parseBriefResult(raw, request));
  }

  /** Offline ledger lookup; never retries the original provider action. */
  async operationStatus(lookup: WhatsappOperationLookup, opts: RunOptions = {}): Promise<WhatsappHelperOutcome> {
    const res = await this.run(
      ['--store', this.storeDir, ...BRIEF_COMMANDS.operationStatus],
      opts,
      JSON.stringify(lookup) + '\n',
    );
    return this.parseBriefWire(res, (raw) => parseBriefStatus(raw, lookup));
  }

  /**
   * Delete from Brief (erase-helper-cached-records): erase one message from this account's own store, offline, and
   * suppress its identity there. Resolves only when the helper re-read its store and nothing of the message remains
   * (`erased: false` = already absent, suppressed all the same); a message whose own send is unsettled is refused.
   */
  async eraseMessage(
    request: { protocolVersion: 1; accountJid: string; storeBinding: string; chatJid: string; messageId: string },
    opts: RunOptions = {},
  ): Promise<{ erased: boolean; checkpoint: 'truncated' | 'busy' }> {
    const res = await this.run(
      ['--store', this.storeDir, ...BRIEF_COMMANDS.eraseMessage],
      opts,
      JSON.stringify(request) + '\n',
    );
    return this.parseBriefWire(res, (raw) => {
      const r = eraseResultSchema.parse(raw);
      return { erased: r.erased, checkpoint: r.checkpoint };
    });
  }

  async verifyRecipients(
    request: WhatsappRecipientCheckInput,
    opts: RunOptions = {},
  ): Promise<WhatsappRecipientCheckResult> {
    const res = await this.run(
      ['--store', this.storeDir, ...BRIEF_COMMANDS.recipientCheck],
      opts,
      JSON.stringify(request) + '\n',
    );
    return this.parseBriefWire(res, (raw) => parseBriefRecipient(raw, request));
  }

  private parseBriefWire<T>(res: RunResult, parse: (raw: unknown) => T): T {
    if (res.loggedOut) throw new WhatsappLinkLostError();
    if (res.code !== 0)
      throw new WacliError(res.errorEvent ? classifyHelperError(res.errorEvent) : 'whatsapp-helper-failed');
    if (!res.stdout.endsWith('\n') || res.stdout.length > 1024 * 1024 || res.stdout.trimEnd().includes('\n')) {
      throw new WacliError('whatsapp-helper-malformed');
    }
    try {
      return parse(JSON.parse(res.stdout) as unknown);
    } catch {
      throw new WacliError('whatsapp-helper-malformed');
    }
  }

  // ─── internals ───────────────────────────────────────────────────────────

  private envelope(res: RunResult): unknown {
    if (res.loggedOut) throw new WhatsappLinkLostError();
    const text = res.stdout.trim() || res.stderrEnvelope || '';
    if (!text) {
      if (res.code === 0) return null;
      throw new WacliError(res.errorEvent ? classifyHelperError(res.errorEvent) : 'whatsapp-helper-failed');
    }
    let parsed: z.infer<typeof envelopeSchema>;
    try {
      parsed = envelopeSchema.parse(JSON.parse(text.split('\n').pop() ?? ''));
    } catch {
      throw new WacliError('whatsapp-helper-malformed');
    }
    if (!parsed.success) throw new WacliError(classifyHelperError(parsed.error ?? res.errorEvent ?? ''));
    if (res.code !== 0)
      throw new WacliError(res.errorEvent ? classifyHelperError(res.errorEvent) : 'whatsapp-helper-failed');
    return parsed.data ?? null;
  }

  private throwOnFailure(res: RunResult): void {
    if (res.loggedOut) throw new WhatsappLinkLostError();
    if (res.code === 0) return;
    if (res.stdout.trim() || res.stderrEnvelope) {
      this.envelope(res);
      return;
    }
    throw new WacliError(res.errorEvent ? classifyHelperError(res.errorEvent) : 'whatsapp-helper-failed');
  }

  private async run(argv: string[], opts: RunOptions, stdinJSON?: string): Promise<RunResult> {
    const allowed = assertAllowed(argv);
    if (stdinJSON !== undefined && !(allowed in BRIEF_COMMANDS)) throw new WacliError('whatsapp-command-refused');
    if (stdinJSON !== undefined && Buffer.byteLength(stdinJSON, 'utf8') > 1024 * 1024)
      throw new WacliError('whatsapp-command-refused');
    const passive = allowed === 'mediaDownload' || allowed === 'status' || allowed === 'operationStatus';
    const lease = await this.ownership?.acquire(
      this.storeDir,
      passive ? 'passive' : 'exclusive',
      opts.signal ?? new AbortController().signal,
      allowed,
    );
    try {
      // A crash after this point can have left a child behind, even if its PID was never reported.
      await lease?.recordLaunchIntent();
      return await this.runSpawn(argv, opts, stdinJSON, lease);
    } finally {
      await lease?.settle();
    }
  }

  private runSpawn(
    argv: string[],
    opts: RunOptions,
    stdinJSON?: string,
    lease?: { bindChild(pid: number | undefined): Promise<void> },
  ): Promise<RunResult> {
    const stallMs = opts.stallMs ?? this.stallMs;
    return new Promise<RunResult>((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new WacliError('whatsapp-cancelled'));
        return;
      }
      let child: ChildProcess;
      try {
        child = this.spawnFn(this.binaryPath, argv, {
          env: this.childEnv(),
          stdio: [stdinJSON === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
      } catch {
        reject(new WacliError('whatsapp-helper-missing'));
        return;
      }
      const bound = lease?.bindChild(child.pid) ?? Promise.resolve();
      const events: WacliEvent[] = [];
      const out: Buffer[] = [];
      let outBytes = 0;
      let errorEvent: string | undefined;
      let stderrEnvelope: string | undefined;
      let loggedOut = false;
      let failure: WacliError | undefined;
      let settled = false;
      let stall: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = (err: WacliError): void => {
        failure ??= err;
        child.kill('SIGTERM');
        killTimer ??= setTimeout(() => child.kill('SIGKILL'), 2000);
        killTimer.unref?.();
      };
      const arm = (): void => {
        if (!stallMs) return;
        if (stall) clearTimeout(stall);
        stall = setTimeout(() => stop(new WacliError('whatsapp-helper-stalled')), stallMs);
        stall.unref?.();
      };
      const onAbort = (): void => stop(new WacliError('whatsapp-cancelled'));
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      arm();
      if (child.stderr) {
        onLines(
          child.stderr,
          (line) => {
            arm();
            const trimmed = line.trim();
            // Non-JSON stderr (a Go panic, a human line) is ignored, never logged.
            if (!trimmed.startsWith('{')) return;
            let event: WacliEvent;
            try {
              const value: unknown = JSON.parse(trimmed);
              // A failure's result envelope arrives here, not on stdout (found on a real account).
              if (envelopeSchema.safeParse(value).success) {
                stderrEnvelope = trimmed;
                return;
              }
              event = eventSchema.parse(value);
            } catch {
              stop(new WacliError('whatsapp-helper-malformed'));
              return;
            }
            // Only a bounded tail is kept: the caller reads the last stop reason, and a chatty helper must not grow memory.
            events.push(event);
            if (events.length > MAX_EVENTS) events.shift();
            if (event.event === 'logged_out') loggedOut = true;
            if (event.event === 'error' && typeof event.data?.message === 'string') errorEvent = event.data.message;
            try {
              opts.onEvent?.(event);
            } catch {
              /* a listener never breaks the run */
            }
          },
          { maxLine: MAX_EVENT_LINE, onOverflow: () => stop(new WacliError('whatsapp-helper-malformed')) },
        );
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        arm();
        outBytes += chunk.length;
        if (outBytes > 4 * 1024 * 1024) stop(new WacliError('whatsapp-helper-malformed'));
        else out.push(chunk);
      });
      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        if (stall) clearTimeout(stall);
        if (killTimer) clearTimeout(killTimer);
        opts.signal?.removeEventListener('abort', onAbort);
        void bound.then(
          () => {
            if (failure) reject(failure);
            else
              resolve({
                code,
                stdout: Buffer.concat(out).toString('utf8'),
                events,
                ...(errorEvent ? { errorEvent } : {}),
                ...(stderrEnvelope ? { stderrEnvelope } : {}),
                loggedOut,
              });
          },
          () => reject(new WacliError('whatsapp-helper-failed')),
        );
      };
      child.once('error', (err: NodeJS.ErrnoException) => {
        failure ??= new WacliError(
          err.code === 'ENOENT' || err.code === 'EACCES' ? 'whatsapp-helper-missing' : 'whatsapp-helper-failed',
        );
        // A returned ChildProcess owns the store until close even if Node
        // never supplied a PID; error alone is not child-death evidence.
        if (child.pid !== undefined) stop(failure);
      });
      child.once('close', (code) => finish(code));
      if (stdinJSON !== undefined) {
        if (!child.stdin) stop(new WacliError('whatsapp-helper-failed'));
        else {
          child.stdin.on('error', () => {
            /* close settles the child; never log stdin */
          });
          try {
            child.stdin.end(stdinJSON);
          } catch {
            stop(new WacliError('whatsapp-helper-failed'));
          }
        }
      }
    });
  }
}
