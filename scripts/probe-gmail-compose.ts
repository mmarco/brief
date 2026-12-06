/**
 * Gmail compose probe (add-gmail-compose task 1.1): how the pinned gog helper's `gmail drafts` commands behave on a
 * real account, before the compose feature is built on them (design.md, Open Questions).
 *
 *   npm run probe:gmail-compose -- --yes-real-account
 *
 * - It refuses to start without `--yes-real-account` and the OAuth client from `.env` (or the main checkout's, from a
 *   linked worktree), before any consent or network call. `--help` only prints.
 * - Consent runs through Brief's own `authorize()` (loopback + PKCE, the system browser opened by `open`) for
 *   gmail.readonly, gmail.compose, openid and email. The tokens stay in this process's memory, Brief's credential
 *   files are never read or written, and the grant is revoked at the end (`revokeToken`).
 * - gog runs from a temporary GOG_HOME (deleted at the end) with the token in its environment only, never argv, and
 *   every body on stdin (`--body-file -`, `--note-file -`). Each gog process may run only its own step's command
 *   (`stepCommands`): `drafts send` only in the send step, the `users.drafts.list` passthrough only in cleanup.
 * - Reply, forward and reply-all drafts are made on received mail and never sent; they are deleted at the end. The one
 *   draft sent is created by the probe and addressed only to the account's own address. Every body carries a unique
 *   marker, so a draft whose id gog's output did not show (or whose step failed, timed out or was stopped) is found by
 *   `users.drafts.list q:"<marker>"` and deleted too, as is one a failed delete leaves behind. Cleanup
 *   (`cleanUpDrafts`) deletes only a tracked draft's own id or a lost draft's single search hit, refuses anything else,
 *   and names on stderr every draft that may remain. Each lookup and delete runs on its own: one failure stops no
 *   other.
 * - SIGINT/SIGTERM stops before the next step, then still deletes the drafts, revokes the grant and removes GOG_HOME.
 *   A repeat within 2 s is ignored (under `npm run` one Ctrl-C arrives twice); a later or third signal exits at once.
 * - It prints JSON: for each step, gog's exit code, the HTTP status it failed with, and its JSON as key paths with
 *   every value replaced by its type (`keyPathTypes`); then six booleans (null when not observed). Never a value:
 *   no address, subject, body, id or gog stderr.
 *
 * gog v0.40.0 differs from the plan's spellings (checked with `--help`, no account): `drafts reply` quotes by default
 * and has no `--quote` (only `--no-quote`), while `drafts update` takes `--quote`; `drafts update` requires
 * `--subject`, so the probe passes the draft's own subject back; `drafts forward` takes its text as `--note-file`, not
 * `--body-file`; `drafts delete` refuses without `--force` under `--no-input`.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authorize, GOOGLE_IDENTITY_SCOPES, GOOGLE_SCOPES, revokeToken } from '../src/connectors/gmail/auth';
import { classifyGogFailure, type GogRunResult } from '../src/connectors/gmail/gog-client';
import { mainCheckoutOf, resolveDotenvFile } from '../src/main/dotenv';
import {
  attachmentCount,
  cleanUpDrafts,
  type DraftTracking,
  draftGone,
  draftIdsOf,
  excludesAddress,
  GMAIL_COMPOSE_SCOPE,
  headerOf,
  keptAfterUpdate,
  keyPathTypes,
  markerQuery,
  messageIdsOf,
  PROBE_USAGE,
  type ProbePhase,
  probeRefusal,
  replyAllCandidate,
  stepCommands,
  stopSignalPolicy,
  stringAt,
  tailsAfterMarker,
  trackDraftStep,
  trackUpdate,
} from './lib/gmailComposeProbe';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONSENT_TIMEOUT_MS = 5 * 60_000;
const GOG_TIMEOUT_MS = 120_000;
/** Received messages read (metadata only) while looking for a reply-all candidate. */
const REPLY_ALL_CANDIDATES = 20;
const RECEIVED = 'in:inbox -from:me -in:chats newer_than:365d';
const WITH_ATTACHMENT = 'has:attachment -from:me -in:chats -in:spam -in:trash newer_than:365d';

/** Aborted by SIGINT/SIGTERM: no new probe step starts, but cleanup, revoke and GOG_HOME removal still run. */
const stop = new AbortController();
const stopSignalAction = stopSignalPolicy();
function onStopSignal(): void {
  const action = stopSignalAction(Date.now());
  if (action === 'ignore') return;
  if (action === 'force') {
    console.error('[probe] forced exit without cleanup. Delete drafts starting "probe" by hand.');
    process.exit(130);
  }
  console.error(
    '[probe] stopping: deleting the probe drafts and revoking the grant first (Ctrl-C again after 2 s to force)…',
  );
  stop.abort();
}

/** gog: BRIEF_GOG_BINARY, else this checkout's resources/gog/gog, else the main checkout's. */
function gogBinary(): string {
  if (process.env.BRIEF_GOG_BINARY) return process.env.BRIEF_GOG_BINARY;
  const own = join(ROOT, 'resources', 'gog', 'gog');
  if (existsSync(own)) return own;
  const main = mainCheckoutOf(ROOT);
  return main ? join(main, 'resources', 'gog', 'gog') : own;
}

const openInBrowser = (url: string): Promise<void> =>
  new Promise((done, fail) => execFile('/usr/bin/open', [url], (error) => (error ? fail(error) : done())));

/** An error as printed: its code when it is code-shaped, else its class; never a message that could carry a value. */
const errorLabel = (e: unknown): string => {
  const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(code)) return code;
  return e instanceof Error ? e.name : 'Error';
};

const tryParse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

interface StepRecord {
  step: string;
  /** How many runs printed this same step and shape (the reply-all search reads several messages). */
  runs: number;
  exitCode: number | null;
  /** The HTTP status gog failed with (`classifyGogFailure`); null on success. */
  status: number | null;
  shape: Record<string, string> | null;
}

interface StepResult {
  ok: boolean;
  json: unknown;
  res: GogRunResult;
}

/** One gog process: the token in its environment, the body (if any) on stdin, only `commands` enabled. */
function runGog(
  binary: string,
  gogHome: string,
  token: string,
  args: readonly string[],
  commands: readonly string[],
  stdin?: string,
) {
  return new Promise<GogRunResult>((done) => {
    const child = spawn(binary, [...args, '--json', '--no-input', `--enable-commands-exact=${commands.join(',')}`], {
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: process.env.HOME ?? '',
        LANG: process.env.LANG ?? 'en_US.UTF-8',
        NO_COLOR: '1',
        GOG_HOME: gogHome,
        GOG_ACCESS_TOKEN: token,
      },
      stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), GOG_TIMEOUT_MS);
    // stdout and stderr are always piped (stdio above), so both streams exist.
    child.stdout?.on('data', (c: Buffer) => out.push(c));
    child.stderr?.on('data', (c: Buffer) => err.push(c));
    child.once('error', (spawnError: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      done({ stdout: '', stderr: '', code: null, spawnError });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      done({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), code });
    });
    if (stdin !== undefined) child.stdin?.end(stdin);
  });
}

/** What the probe found, filled step by step so a failure part-way still prints what was observed. */
interface Findings {
  steps: StepRecord[];
  /** Counts and yes/no facts about the candidates it found and the cleanup, never a value. */
  facts: Record<string, number | boolean>;
  /** null: not observed (no candidate message, or gog's JSON did not show it). */
  booleans: Record<
    | 'quoteKeptAfterUpdate'
    | 'quoteRestoredByUpdateQuote'
    | 'forwardBodyKeptAfterUpdate'
    | 'forwardAttachmentsKeptAfterUpdate'
    | 'getAfterSend404'
    | 'replyAllExcludesSelf',
    boolean | null
  >;
}

async function probe(binary: string, gogHome: string, token: string, findings: Findings): Promise<void> {
  const { steps, facts, booleans } = findings;

  const step = async (
    name: string,
    args: readonly string[],
    opts: { stdin?: string; phase?: ProbePhase } = {},
  ): Promise<StepResult> => {
    const phase = opts.phase ?? 'probe';
    if (phase === 'probe' && stop.signal.aborted) throw Object.assign(new Error('stopped'), { code: 'ABORTED' });
    const res = await runGog(binary, gogHome, token, args, stepCommands(args, phase), opts.stdin);
    if (res.spawnError) throw res.spawnError;
    const json = tryParse(res.stdout);
    const record: StepRecord = {
      step: name,
      runs: 1,
      exitCode: res.code,
      status: res.code === 0 ? null : classifyGogFailure(res).status,
      shape: json === null ? null : keyPathTypes(json),
    };
    const same = steps.find(
      (s) =>
        s.step === record.step &&
        s.exitCode === record.exitCode &&
        s.status === record.status &&
        JSON.stringify(s.shape) === JSON.stringify(record.shape),
    );
    if (same) same.runs += 1;
    else steps.push(record);
    return { ok: res.code === 0, json, res };
  };
  const api = (name: string, method: string, params: Record<string, unknown>, phase: ProbePhase = 'probe') =>
    step(name, ['api', 'call', 'gmail', 'v1', method, '--params', JSON.stringify(params)], { phase });
  const get = (name: string, draftId: string) => step(name, ['gmail', 'drafts', 'get', draftId]);
  /** Unique words for each body, so the text gog put after them (a quote, a forwarded message) can be found. */
  const marker = (what: string): string => `probe ${what} ${randomBytes(6).toString('hex')}`;

  /** The probe's drafts: by id when a step showed one, else by marker (`trackDraftStep`, `cleanUpDrafts`). */
  const tracking: DraftTracking = { toDelete: [], lost: [] };
  /** A draft-making step whose body is `body` (a marker): its id, kept for cleanup, or null. */
  const makeDraft = async (name: string, args: readonly string[], body: string) => {
    const made = await step(name, args, { stdin: body });
    const draftId = trackDraftStep(tracking, { step: name, marker: body, ok: made.ok, json: made.json });
    if (!draftId && made.ok)
      console.error(
        `[probe] warning: "${name}" made a draft but its output showed no id; cleanup looks for it by marker.`,
      );
    return draftId;
  };
  /** `drafts update` with `body` on stdin; its marker is tracked first, since a killed update may still apply. */
  const updateDraft = async (name: string, draftId: string, flags: readonly string[], body: string) => {
    trackUpdate(tracking, draftId, body);
    await step(name, ['gmail', 'drafts', 'update', draftId, ...flags, '--body-file', '-'], { stdin: body });
  };

  try {
    const profile = await api('users.getProfile', 'users.getProfile', { userId: 'me' });
    const self = stringAt(profile.json, 'emailAddress');
    if (!self) throw Object.assign(new Error('no profile address'), { code: 'NO_SELF_ADDRESS' });

    const received = messageIdsOf(
      (
        await api('users.messages.list (received)', 'users.messages.list', {
          userId: 'me',
          q: RECEIVED,
          maxResults: REPLY_ALL_CANDIDATES,
        })
      ).json,
    );
    const withAttachment = messageIdsOf(
      (
        await api('users.messages.list (attachment)', 'users.messages.list', {
          userId: 'me',
          q: WITH_ATTACHMENT,
          maxResults: 1,
        })
      ).json,
    );
    facts.receivedFound = received.length;
    facts.attachmentMessageFound = withAttachment.length > 0;

    let replyAllId: string | null = null;
    for (const id of received) {
      const meta = await api('users.messages.get (metadata)', 'users.messages.get', {
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Cc'],
      });
      const headers = {
        from: headerOf(meta.json, 'From'),
        to: headerOf(meta.json, 'To'),
        cc: headerOf(meta.json, 'Cc'),
      };
      if (replyAllCandidate(headers, self)) {
        replyAllId = id;
        break;
      }
    }
    facts.replyAllCandidateFound = replyAllId !== null;

    // Reply (gog quotes by default), then replace the body: is the quote still there? Then replace it again with
    // `--quote`: does that put the quote back?
    const replyTo = received[0];
    if (replyTo) {
      const [a, b, c] = [marker('reply'), marker('reply update'), marker('reply requote')];
      const draftId = await makeDraft('drafts reply', ['gmail', 'drafts', 'reply', replyTo, '--body-file', '-'], a);
      if (draftId) {
        const created = await get('drafts get (reply, created)', draftId);
        const subject = headerOf(created.json, 'Subject') ?? '';
        const quote = tailsAfterMarker(created.json, a);
        await updateDraft('drafts update (reply)', draftId, ['--subject', subject], b);
        const updated = await get('drafts get (reply, updated)', draftId);
        booleans.quoteKeptAfterUpdate = keptAfterUpdate(quote, tailsAfterMarker(updated.json, b));
        await updateDraft('drafts update --quote (reply)', draftId, ['--subject', subject, '--quote'], c);
        const requoted = await get('drafts get (reply, updated with --quote)', draftId);
        booleans.quoteRestoredByUpdateQuote = keptAfterUpdate(quote, tailsAfterMarker(requoted.json, c));
      }
    }

    // Forward a message with attachments, then replace the body: are the forwarded text and files still there?
    const forwardOf = withAttachment[0];
    if (forwardOf) {
      const [a, b] = [marker('forward'), marker('forward update')];
      const draftId = await makeDraft(
        'drafts forward',
        ['gmail', 'drafts', 'forward', forwardOf, '--to', self, '--note-file', '-'],
        a,
      );
      if (draftId) {
        const created = await get('drafts get (forward, created)', draftId);
        const subject = headerOf(created.json, 'Subject') ?? '';
        await updateDraft('drafts update (forward)', draftId, ['--subject', subject], b);
        const updated = await get('drafts get (forward, updated)', draftId);
        booleans.forwardBodyKeptAfterUpdate = keptAfterUpdate(
          tailsAfterMarker(created.json, a),
          tailsAfterMarker(updated.json, b),
        );
        const [before, after] = [attachmentCount(created.json), attachmentCount(updated.json)];
        facts.forwardAttachmentsBefore = before;
        facts.forwardAttachmentsAfter = after;
        booleans.forwardAttachmentsKeptAfterUpdate = before === 0 ? null : after === before;
      }
    }

    // Reply-all on a message the account received beside someone else: does the draft leave the account out?
    if (replyAllId) {
      const draftId = await makeDraft(
        'drafts reply-all',
        ['gmail', 'drafts', 'reply-all', replyAllId, '--body-file', '-'],
        marker('reply all'),
      );
      if (draftId)
        booleans.replyAllExcludesSelf = excludesAddress((await get('drafts get (reply-all)', draftId)).json, self);
    }

    // A new draft to the account itself, sent; then the draft id is read again.
    const sendId = await makeDraft(
      'drafts create',
      ['gmail', 'drafts', 'create', '--to', self, '--subject', 'probe', '--body-file', '-'],
      marker('create'),
    );
    if (sendId) {
      const sent = await step('drafts send', ['gmail', 'drafts', 'send', sendId]);
      if (sent.ok) {
        // Sent: the draft is gone, nothing to delete.
        tracking.toDelete.splice(
          tracking.toDelete.findIndex((t) => t.draftId === sendId),
          1,
        );
        booleans.getAfterSend404 = draftGone((await get('drafts get (after send)', sendId)).res);
      }
    }
  } finally {
    await cleanUp();
  }

  /** `cleanUpDrafts` over gog: drafts.list and drafts.delete in the cleanup phase, its warnings on stderr. */
  async function cleanUp(): Promise<void> {
    const result = await cleanUpDrafts(tracking, {
      search: async (markers) => {
        const found = await api(
          'users.drafts.list (cleanup)',
          'users.drafts.list',
          { userId: 'me', q: markerQuery(markers) },
          'cleanup',
        );
        return found.ok ? draftIdsOf(found.json) : null;
      },
      remove: async (draftId) =>
        (await step('drafts delete', ['gmail', 'drafts', 'delete', draftId, '--force'], { phase: 'cleanup' })).ok,
      wait: (ms) => new Promise((done) => setTimeout(done, ms)),
      warn: (line) => console.error(`[probe] warning: ${line}`),
    });
    Object.assign(facts, result);
    if (result.cleanupFailures > 0)
      console.error(
        `[probe] warning: ${result.cleanupFailures} cleanup step(s) failed; check Drafts for messages starting "probe".`,
      );
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log(PROBE_USAGE);
    return;
  }
  const dotenv = resolveDotenvFile(ROOT);
  if (dotenv) process.loadEnvFile(dotenv.path);
  const clientId = process.env.BRIEF_GMAIL_OAUTH_CLIENT_ID;
  const clientSecret = process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET;
  const refusal = probeRefusal(args, clientId, clientSecret);
  if (refusal || !clientId || !clientSecret) {
    console.error(refusal);
    process.exit(2);
  }
  const binary = gogBinary();
  if (!existsSync(binary)) {
    console.error('[probe] refused: gog is not installed (npm run install:gog).');
    process.exit(2);
  }
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '';
  process.on('SIGINT', onStopSignal);
  process.on('SIGTERM', onStopSignal);

  console.error('[probe] opening Google consent in your browser…');
  const tokens = await authorize({
    credentials: { clientId, clientSecret },
    openUrl: openInBrowser,
    timeoutMs: CONSENT_TIMEOUT_MS,
    scopes: [GOOGLE_SCOPES.gmail, GMAIL_COMPOSE_SCOPE, ...GOOGLE_IDENTITY_SCOPES],
    prompt: 'select_account consent',
    signal: stop.signal,
  });
  const findings: Findings = {
    steps: [],
    facts: {},
    booleans: {
      quoteKeptAfterUpdate: null,
      quoteRestoredByUpdateQuote: null,
      forwardBodyKeptAfterUpdate: null,
      forwardAttachmentsKeptAfterUpdate: null,
      getAfterSend404: null,
      replyAllExcludesSelf: null,
    },
  };
  let failed: string | null = null;
  let gogHome: string | null = null;
  try {
    if (!tokens.scope.split(/\s+/).includes(GMAIL_COMPOSE_SCOPE))
      throw Object.assign(new Error('compose not granted'), { code: 'COMPOSE_NOT_GRANTED' });
    gogHome = mkdtempSync(join(tmpdir(), 'brief-gog-compose-probe-'));
    await probe(binary, gogHome, tokens.accessToken, findings);
  } catch (error) {
    failed = errorLabel(error);
  } finally {
    const revoked = await revokeToken(tokens);
    if (gogHome) rmSync(gogHome, { recursive: true, force: true });
    console.log(
      JSON.stringify(
        {
          gog: version.trim().split(/\s+/)[0] ?? null,
          ...(failed ? { failed } : {}),
          revoked,
          facts: findings.facts,
          booleans: findings.booleans,
          steps: findings.steps,
        },
        null,
        2,
      ),
    );
  }
  if (stop.signal.aborted) process.exit(130);
  if (failed) process.exit(1);
}

// The npm form (`vite-node scripts/probe-gmail-compose.ts --`) does not name this file as the entry, so it runs on
// import; tests import scripts/lib/gmailComposeProbe.ts instead.
main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(`[probe] failed: ${errorLabel(error)}`);
    process.exit(1);
  },
);
