/**
 * The dev fixtures (BRIEF_*_FIXTURE), in one place (task 13.3): the only
 * production module that may import test doubles or fixture corpora
 * (tests/architecture/rules.ts). Production code reaches it only through the
 * port (src/main/devFixturePort.ts), installed by the composition roots:
 * main installs it in a dev build only, so a stray fixture variable on a
 * packaged install never swaps a real source for a fake.
 */
import { spawnOwned } from '../shared/node/ownedProcess';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { NativeContacts } from '../connectors/apple-contacts/native/index.js';
import { createContactsFixture } from '../connectors/apple-contacts/test-fixtures.js';
import {
  buildEmlxFile,
  buildFixtureEnvelopeIndex,
  writeFixtureEmlxStore,
  writeFixtureAccountsDb,
  FIXTURE_ACCOUNT_ADDRESS,
} from '../connectors/apple-mail/test-fixtures.js';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures.js';
import { GOOGLE_SCOPES } from '../connectors/gmail/auth.js';
import {
  FIXTURE_STAR_SCOPE,
  FIXTURE_WORK_EMAIL,
  GMAIL_FIXTURE_COMPOSE_OUTCOMES,
  GMAIL_FIXTURE_STAR_OUTCOMES,
  createGmailFixture,
  defaultFixtureMessages,
  type GmailFixtureCorpus,
  type GmailFixtureOptions,
  type GmailFixtureStarOutcome,
  type GmailFixtureComposeOutcome as FakeGmailComposeOutcome,
  fixtureTokens,
  fixtureWorkTokens,
  type GmailFixture,
} from '../connectors/gmail/test-fixtures.js';
import {
  OUTLOOK_FIXTURE_STAR_OUTCOMES,
  createOutlookFixture,
  type OutlookFixture,
  type OutlookFixtureStarOutcome,
  type OutlookFlagStatus,
} from '../connectors/outlook-mail/test-fixtures.js';
import { FIXTURE_SESSION } from '../connectors/slack/test-fixtures.js';
import type {
  ContactsFixtureScenario,
  DevFixtures,
  GmailFixtureComposeOutcome,
  OutlookFixtureComposeOutcome,
  PriorityMatchFixture,
} from './devFixturePort.js';
import type { MicrosoftAuthPort } from './microsoft/authPort.js';
import { fixtureMicrosoftAuth } from './microsoft/testing/fixtureAuth.js';
import { outlookFixtureMode, type OutlookFixtureMode } from '../shared/web/microsoft.js';
import { createAppleMailComposeFixture } from './testing/appleMailComposeFixture.js';

const CONTACTS_SCENARIOS: Record<string, ContactsFixtureScenario> = {
  '1': 'default',
  slow: 'slow',
  empty: 'empty',
  error: 'error',
  oversize: 'oversize',
  groups: 'groups',
};

/**
 * BRIEF_PRIORITY_MATCH_FIXTURE (add-inbox-priorities D13): reads the list of `{ contains, answers }` at `path` once.
 * A request is answered from the first entry whose `contains` is a case-sensitive substring of the message text, by
 * priority text; a priority that entry does not name, or every priority when no entry matches, answers 0. The file's
 * resolved location (links followed) must be inside `profileRoot`, the profile the app runs on: a variable exported in
 * a shell never writes scripted answers into another profile. A bad file throws an error that names the variable and
 * never the file's content.
 */
function priorityMatchFixture(path: string, profileRoot: string): PriorityMatchFixture {
  const refuse = (reason: string): Error => new Error(`BRIEF_PRIORITY_MATCH_FIXTURE ${reason}`);
  if (!isAbsolute(path)) throw refuse('must be an absolute path');
  let real: string;
  let profile: string;
  try {
    real = realpathSync(path);
    profile = realpathSync(profileRoot);
  } catch {
    throw refuse('names a file that cannot be read');
  }
  const inside = relative(profile, real);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw refuse('must name a file inside the profile directory');
  }
  let text: string;
  try {
    text = readFileSync(real, 'utf8');
  } catch {
    throw refuse('names a file that cannot be read');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw refuse('names a file that is not JSON');
  }
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!Array.isArray(parsed)) throw refuse('must hold a list of { contains, answers }');
  const entries = parsed.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.contains !== 'string' || !isRecord(entry.answers)) {
      throw refuse('must hold a list of { contains, answers }');
    }
    const answers = new Map<string, number>();
    for (const [priority, p] of Object.entries(entry.answers)) {
      if (typeof p !== 'number') throw refuse('answers must be numbers');
      answers.set(priority, p);
    }
    return { contains: entry.contains, answers };
  });
  return {
    decide: (request) => {
      const entry = entries.find((e) => request.state.includes(e.contains));
      const answers = Object.fromEntries(
        Object.entries(request.questions).map(([id, priority]) => [id, entry?.answers.get(priority) ?? 0]),
      );
      return { ok: true, answers, inputTokens: 0 };
    },
  };
}

/**
 * The fake address book (docs/designs/contact-docs.md §4.11), with the
 * scenario a dev run asked for: slow waits two seconds, the others end the
 * snapshot as a real store would. `groups` is its own book (the default cards
 * plus acquired Contact Groups), served as it is.
 */
function scenarioContacts(base: NativeContacts, scenario: ContactsFixtureScenario): NativeContacts {
  if (scenario === 'default' || scenario === 'groups') return base;
  return {
    ...base,
    fetchBoundedSnapshot: async (maxCards: number, maxBytes: number) => {
      if (scenario === 'slow') await new Promise((resolve) => setTimeout(resolve, 2_000));
      if (scenario === 'error') throw new Error('contacts-fixture-error');
      if (scenario === 'oversize') throw new Error('contacts-snapshot-limit');
      if (scenario === 'empty')
        return { cards: [], complete: true, changed: false, authorization: 'authorized' as const };
      return base.fetchBoundedSnapshot(maxCards, maxBytes);
    },
  };
}

/**
 * The Envelope Index fixture: three messages dated recently, so they fall
 * inside the rolling backfill window, anchored to one instant per process so
 * re-opens are idempotent.
 */
function mailFixtureOpener(nowSec: number): ReturnType<typeof buildFixtureEnvelopeIndex> {
  return buildFixtureEnvelopeIndex([
    {
      rowid: 1,
      messageIdHeader: '<fixture-anna-1@example.com>',
      subject: 'Q3 launch sync',
      subjectPrefix: '',
      summary: 'Reschedule to Thursday?',
      senderAddress: 'anna.lopez@example.com',
      senderName: 'Anna Lopez',
      recipients: ['team@example.com'],
      dateSentSec: nowSec - 3600,
      dateReceivedSec: nowSec - 3600,
      conversationId: 1,
      deleted: 0,
    },
    {
      rowid: 2,
      messageIdHeader: '<fixture-tomas-1@example.com>',
      subject: 'Lunch this week?',
      subjectPrefix: '',
      summary: "I'm in town Thurs/Fri",
      senderAddress: 'tomas.pereira@example.com',
      senderName: 'Tomas Pereira',
      recipients: ['me@example.com'],
      dateSentSec: nowSec - 7200,
      dateReceivedSec: nowSec - 7200,
      conversationId: 2,
      deleted: 0,
    },
    {
      rowid: 3,
      messageIdHeader: '<fixture-priya-1@example.com>',
      subject: 'Quarterly check-in agenda',
      subjectPrefix: 'Re: ',
      summary: 'Here is the draft agenda for our call.',
      senderAddress: 'priya@example.com',
      senderName: 'Priya Singh',
      recipients: ['me@example.com'],
      dateSentSec: nowSec - 86_400,
      dateReceivedSec: nowSec - 86_400,
      conversationId: 3,
      deleted: 0,
    },
  ]);
}

/** BRIEF_OUTLOOK_MAIL_FIXTURE's sign-in behaviour, by the one shared reading (main's wiring uses the same); null is off. */
function outlookMode(env: NodeJS.ProcessEnv): OutlookFixtureMode | null {
  return outlookFixtureMode(env.BRIEF_OUTLOOK_MAIL_FIXTURE);
}

/**
 * `BRIEF_OUTLOOK_MAIL_FIXTURE_STARS=fail|offline|gone|hang` (complete-uat-ws03-chat-threads-stars D11), read only while
 * the Outlook fixture itself is on: every star write (flag PATCH) this process's fixture answers fails that way.
 */
function outlookStars(env: NodeJS.ProcessEnv): { starOutcome?: OutlookFixtureStarOutcome } {
  const outcome = env.BRIEF_OUTLOOK_MAIL_FIXTURE_STARS as OutlookFixtureStarOutcome | undefined;
  return outlookMode(env) && outcome && OUTLOOK_FIXTURE_STAR_OUTCOMES.includes(outcome) ? { starOutcome: outcome } : {};
}

/**
 * The e2e hook on `globalThis.__briefOutlookFixture` (add-microsoft-outlook-mail 12.1), set only while
 * BRIEF_OUTLOOK_MAIL_FIXTURE is on and so only in a process that installed these fixtures (main in a dev build, the
 * backfill worker). A spec reads it through `app.evaluate`: this process's Graph call ledger ("<METHOD> <pathname>"),
 * the same ledger split by the mailbox each call's token was for (kept under a hash of the address, never the address
 * or the token), the interactive sign-ins its fake auth answered, and a hold that keeps Graph replies back until
 * released (a held request still ends on its own abort), so a spec can catch an import while it runs. For message
 * stars (complete-uat-ws03-chat-threads-stars D11): the star writes this process's fixture answered
 * ("<flagStatus> <message id>"), an external flag change the next check in this process reads, and a message's flag.
 */
export interface OutlookFixtureHook {
  calls(): readonly string[];
  /** The calls made with `address`'s token, in order. */
  callsFor(address: string): readonly string[];
  /** Every call as [account tag, call]; the tag is a hash, or '' when the call carried no fixture token. */
  accountCalls(): ReadonlyArray<readonly [string, string]>;
  interactiveSignIns(): number;
  hold(): void;
  release(): void;
  starWrites(): string[];
  setFlag(id: string, status: OutlookFlagStatus): boolean;
  flagOf(id: string): OutlookFlagStatus | null;
}

/** A mailbox's ledger key: a hash of its address, so the ledger never holds an address. */
const accountTag = (address: string): string => createHash('sha256').update(address).digest('hex').slice(0, 16);

/** One fixture request as the ledger writes it, with the tag of the mailbox its bearer token is for. */
function ledgerEntry(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): [string, string] {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : input instanceof URL ? input.href : String(input));
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  const auth = new Headers(init?.headers ?? request?.headers).get('authorization') ?? '';
  const address = /^Bearer fixture-at:(.+)$/.exec(auth)?.[1];
  return [address === undefined ? '' : accountTag(address), `${method} ${url.pathname}`];
}

const abortError = (): Error => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });

/** Waits for `gate`, or rejects as soon as `signal` aborts. */
function heldUntil(gate: Promise<void>, signal: AbortSignal | null | undefined): Promise<void> {
  if (!signal) return gate;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    void gate.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

const MAIL_FIXTURE_BODY =
  'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nFixture message body\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=test.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\ncGRm\r\n--b--\r\n';

/**
 * D10 test knobs (e2e/gmail-compose.spec.ts): `BRIEF_GMAIL_FIXTURE_CONTENTION=1` makes every Gmail fake refuse a draft
 * write with 429 within a second of a read for the same mailbox, as the real account's quota did during an import.
 */
function gmailContention(env: NodeJS.ProcessEnv): Pick<GmailFixtureOptions, 'quotaContention'> {
  return env.BRIEF_GMAIL_FIXTURE_CONTENTION === '1' ? { quotaContention: true } : {};
}

/** `BRIEF_GMAIL_FIXTURE_SLOW_WALK=1` keeps a Gmail import busy: SLOW_WALK_MESSAGES more messages, each read slowed. */
const SLOW_WALK_MESSAGES = 400;
const SLOW_WALK_READ_MS = 250;
function slowWalk(env: NodeJS.ProcessEnv): Pick<GmailFixtureOptions, 'messages' | 'readDelayMs'> {
  if (env.BRIEF_GMAIL_FIXTURE_SLOW_WALK !== '1') return {};
  const now = Date.now();
  const base = defaultFixtureMessages(now);
  const { attachments: _attachments, bodyAttachmentId: _deferred, ...template } = base[0]!;
  const bulk = Array.from({ length: SLOW_WALK_MESSAGES }, (_, i) => ({
    ...template,
    id: `fxbulk${String(i).padStart(4, '0')}`,
    threadId: `fxbulk-thread-${i}`,
    subject: `Busy import ${i}`,
    messageIdHeader: `<fxbulk-${i}@fixture.example>`,
    internalDate: now - (i + 30) * 60_000,
  }));
  return { messages: [...base, ...bulk], readDelayMs: SLOW_WALK_READ_MS };
}

/**
 * `BRIEF_GMAIL_FIXTURE_STARS=fail|offline|gone|hang` (complete-uat-ws03-chat-threads-stars D11), read only while the
 * Gmail fixture itself is on: every star write main's fake answers fails that way (e2e/gmail-stars.spec.ts).
 */
function gmailStars(env: NodeJS.ProcessEnv): Pick<GmailFixtureOptions, 'starOutcome'> {
  const on = env.BRIEF_GMAIL_FIXTURE && env.BRIEF_GMAIL_FIXTURE !== '0';
  const outcome = env.BRIEF_GMAIL_FIXTURE_STARS as GmailFixtureStarOutcome | undefined;
  return on && outcome && GMAIL_FIXTURE_STAR_OUTCOMES.includes(outcome) ? { starOutcome: outcome } : {};
}

/**
 * The e2e hook on `globalThis.__briefGmailFixture` (complete-uat-ws03-chat-threads-stars D11), set only while
 * BRIEF_GMAIL_FIXTURE is on: an external star change on main's fake (the next check reads it), the labels the next
 * check would read, and the star writes main's fake answered. It throws until main's fake exists (after sign-in).
 */
export interface GmailFixtureHook {
  setStarred(id: string, on: boolean): boolean;
  labelIds(id: string): string[] | null;
  starWrites(): string[];
}

/** The port's compose outcomes and the Gmail fake's are one union: this fails to compile when they drift. */
type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const composeUnionsAgree: SameUnion<GmailFixtureComposeOutcome, FakeGmailComposeOutcome> = true;
void composeUnionsAgree;

/** A comma list's known values, trimmed; anything else is ignored. */
function knownValues<T extends string>(value: string | undefined, known: readonly T[]): ReadonlySet<T> {
  const values = (value ?? '').split(',').map((v) => v.trim());
  return new Set(known.filter((k) => values.includes(k)));
}

/**
 * `BRIEF_GMAIL_FIXTURE_COMPOSE` (complete-uat-ws08-compose-sending D8), read only while the Gmail fixture itself is on:
 * the outcomes main's Gmail fake forces on compose calls (`GmailFixtureComposeOutcome` in the fake has each meaning).
 */
function gmailComposeOutcomes(env: NodeJS.ProcessEnv): ReadonlySet<GmailFixtureComposeOutcome> {
  const on = env.BRIEF_GMAIL_FIXTURE && env.BRIEF_GMAIL_FIXTURE !== '0';
  return on ? knownValues(env.BRIEF_GMAIL_FIXTURE_COMPOSE, GMAIL_FIXTURE_COMPOSE_OUTCOMES) : new Set();
}

const OUTLOOK_FIXTURE_COMPOSE_OUTCOMES: readonly OutlookFixtureComposeOutcome[] = [
  'save-fail',
  'send-lost',
  'send-lost-unsent',
  'send-lost-gone',
  'send-hang',
  'check-fail',
];

/**
 * `BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE` (D8), read only while the Outlook fixture itself is on: the fixture's Graph fetch
 * fails a draft save (create, native reply/forward, update) with a 500 before writing (`save-fail`), and a send by
 * sending then losing the reply (`send-lost`), losing it unsent (`send-lost-unsent`), deleting the draft and losing it
 * (`send-lost-gone`), or never answering until aborted (`send-hang`). A lost reply is a network failure (`TypeError`).
 * With several send values set, one applies: send-hang, then send-lost-unsent, send-lost-gone, send-lost. `check-fail`
 * is not the Graph fetch's: emailComposeBindings fails Check again's evidence read.
 */
function outlookComposeOutcomes(env: NodeJS.ProcessEnv): ReadonlySet<OutlookFixtureComposeOutcome> {
  return outlookMode(env)
    ? knownValues(env.BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE, OUTLOOK_FIXTURE_COMPOSE_OUTCOMES)
    : new Set();
}

/** `{"flag": …}` and nothing else: the star writer's PATCH body, which is no draft save. */
function flagOnlyBody(body: unknown): boolean {
  if (typeof body !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return !!parsed && typeof parsed === 'object' && Object.keys(parsed).join() === 'flag';
  } catch {
    return false;
  }
}

/**
 * BRIEF_GMAIL_FIXTURE_CORPUS=filing (D9), media (complete-uat-ws07 D2), designed or references (compact-inbox-density-and-controls D11), read only while the Gmail fixture itself
 * is on.
 */
function gmailCorpus(env: NodeJS.ProcessEnv): GmailFixtureCorpus | undefined {
  const on = env.BRIEF_GMAIL_FIXTURE && env.BRIEF_GMAIL_FIXTURE !== '0';
  const value = env.BRIEF_GMAIL_FIXTURE_CORPUS;
  return on &&
    (value === 'filing' ||
      value === 'media' ||
      value === 'designed' ||
      value === 'references' ||
      value === 'assistant-dock')
    ? value
    : undefined;
}

/** The fixtures, reading their switches from `env` each time they are asked. */
export function createDevFixtures(env: NodeJS.ProcessEnv = process.env): DevFixtures {
  let contacts: NativeContacts | null = null;
  let groupedContacts: NativeContacts | null = null;
  let gmail: GmailFixture | null = null;
  /** Add Google account sign-ins so far: the first grants the first fixture mailbox, later ones the second. */
  let gmailAdds = 0;
  /** Fake Google consents so far, any account: 'oauth-no-compose' grants compose from the second on. */
  let gmailConsents = 0;
  let outlook: OutlookFixture | null = null;
  const microsoftAuths = new Map<OutlookFixtureMode, MicrosoftAuthPort>();
  const outlookFixture = (): OutlookFixture => (outlook ??= createOutlookFixture(outlookStars(env)));
  /**
   * A forced compose outcome for one Graph request (BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE), or null to answer it as usual.
   * A request the fixture does not see is still put in its call ledger, so every attempt is counted.
   */
  const outlookCompose = async (
    input: Parameters<typeof fetch>[0],
    init: Parameters<typeof fetch>[1],
    signal: AbortSignal | null | undefined,
  ): Promise<Response | null> => {
    const outcomes = outlookComposeOutcomes(env);
    if (outcomes.size === 0) return null;
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : input instanceof URL ? input.href : String(input));
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    let parts: string[];
    try {
      parts = url.pathname.split('/').map(decodeURIComponent);
    } catch {
      return null; // A malformed escape is no compose call; the fixture answers it as it would.
    }
    if (
      url.origin !== 'https://graph.microsoft.com' ||
      parts[1] !== 'v1.0' ||
      parts[2] !== 'me' ||
      parts[3] !== 'messages'
    )
      return null;
    const [, , , , id, action] = parts;
    const unseen = (): void => void outlookFixture().calls.push(`${method} ${url.pathname}`);
    const save =
      (method === 'POST' && parts.length === 4) ||
      (method === 'POST' &&
        parts.length === 6 &&
        ['createReply', 'createReplyAll', 'createForward'].includes(action!)) ||
      (method === 'PATCH' && parts.length === 5 && !flagOnlyBody(init?.body));
    if (save && outcomes.has('save-fail')) {
      unseen();
      return new Response(JSON.stringify({ error: { code: 'ErrorInternalServerError', message: 'save-fail' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method !== 'POST' || parts.length !== 6 || action !== 'send' || !id) return null;
    if (outcomes.has('send-hang')) {
      unseen();
      await heldUntil(new Promise<void>(() => {}), signal);
    }
    if (outcomes.has('send-lost-unsent')) {
      unseen();
      throw new TypeError('fetch failed');
    }
    if (outcomes.has('send-lost-gone')) {
      unseen();
      const auth = new Headers(init?.headers ?? request?.headers).get('authorization') ?? '';
      const address = /^Bearer fixture-at:(.+)$/.exec(auth)?.[1];
      if (address !== undefined) {
        try {
          outlookFixture().corpus.destroy(address, id);
        } catch {
          // Not this mailbox's message: nothing to remove, and the reply is lost all the same.
        }
      }
      throw new TypeError('fetch failed');
    }
    if (outcomes.has('send-lost')) {
      const sent = await outlookFixture().fetchImpl(input, init);
      if (sent.status !== 202) return sent;
      await sent.body?.cancel();
      throw new TypeError('fetch failed');
    }
    return null;
  };
  let interactiveSignIns = 0;
  let gate: { promise: Promise<void>; release(): void } | null = null;
  let graphFetch: typeof fetch | null = null;
  const accountLedger: Array<[string, string]> = [];
  if (outlookMode(env)) {
    const hook: OutlookFixtureHook = {
      calls: () => [...outlookFixture().calls],
      callsFor: (address) => {
        const tag = accountTag(address);
        return accountLedger.filter(([t]) => t === tag).map(([, call]) => call);
      },
      accountCalls: () => accountLedger.map(([tag, call]) => [tag, call] as const),
      interactiveSignIns: () => interactiveSignIns,
      hold: () => {
        if (gate) return;
        let release = (): void => {};
        const promise = new Promise<void>((resolve) => (release = resolve));
        gate = { promise, release };
      },
      release: () => {
        const held = gate;
        gate = null;
        held?.release();
      },
      starWrites: () => [...outlookFixture().stars.writes],
      setFlag: (id, status) => outlookFixture().stars.setFlag(id, status),
      flagOf: (id) => outlookFixture().stars.flagOf(id),
    };
    (globalThis as typeof globalThis & { __briefOutlookFixture?: OutlookFixtureHook }).__briefOutlookFixture = hook;
  }
  if (env.BRIEF_GMAIL_FIXTURE && env.BRIEF_GMAIL_FIXTURE !== '0') {
    const started = (): GmailFixture => {
      if (!gmail) throw new Error('gmail-fixture-not-started');
      return gmail;
    };
    const hook: GmailFixtureHook = {
      setStarred: (id, on) => started().setStarred(id, on),
      labelIds: (id) => started().labelIdsOf(id),
      starWrites: () => started().starWrites(),
    };
    (globalThis as typeof globalThis & { __briefGmailFixture?: GmailFixtureHook }).__briefGmailFixture = hook;
  }
  const mailAnchorSec = Math.floor(Date.now() / 1000);
  return {
    helperSpawn: (kind) => {
      const enabled = kind === 'wacli' ? env.BRIEF_WHATSAPP_FIXTURE === '1' : env.BRIEF_SLACK_FIXTURE === '1';
      if (process.platform !== 'win32' || !enabled) return undefined;
      const entry = join(env.BRIEF_DEV_PROJECT_DIR ?? process.cwd(), 'seeds', kind + '-fixture', kind + '-stub.mjs');
      return (_file, args, options) =>
        spawnOwned(process.execPath, [entry, ...args], {
          ...options,
          env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
          shell: false,
        });
    },
    contactsScenario: () => {
      const v = env.BRIEF_CONTACTS_FIXTURE ?? '';
      return Object.hasOwn(CONTACTS_SCENARIOS, v) ? CONTACTS_SCENARIOS[v]! : null;
    },
    contactsNative: (scenario = 'default') =>
      scenarioContacts(
        scenario === 'groups'
          ? (groupedContacts ??= createContactsFixture('groups'))
          : (contacts ??= createContactsFixture()),
        scenario,
      ),
    gmailMode: () => {
      const v = env.BRIEF_GMAIL_FIXTURE;
      return v && v !== '0' ? v : undefined;
    },
    gmailCorpus: () => gmailCorpus(env),
    gmailComposeOutcomes: () => gmailComposeOutcomes(env),
    gmail: (gogHome) =>
      (gmail ??= createGmailFixture({
        stateDir: gogHome,
        readFailureFile: env.BRIEF_GMAIL_FIXTURE_READ_FAILURE_FILE,
        corpus: gmailCorpus(env),
        imageOrigin: env.BRIEF_EMAIL_IMAGE_FIXTURE_ORIGIN,
        ...gmailContention(env),
        ...gmailStars(env),
        composeOutcomes: gmailComposeOutcomes(env),
      })),
    gmailWalk: (gogHome) =>
      createGmailFixture({
        attachmentFixtures: true,
        stateDir: gogHome,
        readFailureFile: env.BRIEF_GMAIL_FIXTURE_READ_FAILURE_FILE,
        corpus: gmailCorpus(env),
        imageOrigin: env.BRIEF_EMAIL_IMAGE_FIXTURE_ORIGIN,
        ...gmailContention(env),
        ...slowWalk(env),
      }),
    gmailTokens: (loginHint) => {
      const work = loginHint !== undefined ? loginHint === FIXTURE_WORK_EMAIL : gmailAdds++ > 0;
      const tokens = work ? fixtureWorkTokens() : fixtureTokens();
      const firstConsent = gmailConsents++ === 0;
      // 'oauth-no-compose': the first consent leaves sending off, so e2e can
      // drive Enable sending; every later one (an Add or a re-consent) grants it.
      if (env.BRIEF_GMAIL_FIXTURE === 'oauth-no-compose')
        return firstConsent ? { ...tokens, scope: GOOGLE_SCOPES.gmail } : tokens;
      // '1' grants star sync (gmail.modify) too; 'oauth-no-star' leaves it off on the first consent, so e2e can drive
      // Allow star sync (complete-uat-ws03-chat-threads-stars D7).
      if (env.BRIEF_GMAIL_FIXTURE === 'oauth-no-star' && firstConsent) return tokens;
      return { ...tokens, scope: `${tokens.scope} ${FIXTURE_STAR_SCOPE}` };
    },
    appleMailOn: () => env.BRIEF_APPLE_MAIL_FIXTURE === '1',
    appleMailCompose: (profileRoot, owner) =>
      env.BRIEF_APPLE_MAIL_FIXTURE === '1' ? createAppleMailComposeFixture(profileRoot).provider(owner) : null,
    appleMailComposeBinding: (profileRoot, owner, nativeMessageId) =>
      env.BRIEF_APPLE_MAIL_FIXTURE === '1'
        ? createAppleMailComposeFixture(profileRoot).binding(owner, nativeMessageId)
        : null,
    async appleMailIndex(dir) {
      const root = join(dir, 'V10'),
        path = join(root, 'MailData', 'Envelope Index');
      if (!existsSync(path)) {
        mkdirSync(join(root, 'MailData'), { recursive: true });
        const fixture = mailFixtureOpener(mailAnchorSec);
        fixture.exec(
          'UPDATE recipients SET message=(SELECT ROWID FROM messages WHERE message_id=recipients.message),type=type-1; CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)',
        );
        const boxes = fixture.prepare('SELECT ROWID id FROM mailboxes').all() as { id: number }[];
        for (const box of boxes)
          fixture
            .prepare('UPDATE mailboxes SET url=? WHERE ROWID=?')
            .run('imap://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/INBOX', box.id);
        await fixture.backup(path);
        fixture.close();
        writeFixtureEmlxStore({
          mailRoot: root,
          files: [1, 2, 3].map((rowid) => ({ rowid, contents: buildEmlxFile(MAIL_FIXTURE_BODY) })),
        });
        // The Accounts database beside the fixture store (accounts-db.ts resolves it from the index path).
        const accounts = join(dirname(dir), 'Accounts', 'Accounts4.sqlite');
        mkdirSync(dirname(accounts), { recursive: true });
        if (!existsSync(accounts))
          writeFixtureAccountsDb(accounts, [
            {
              uuid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
              username: null,
              smtp: { uuid: '99999999-8888-7777-6666-555555555555', identity: FIXTURE_ACCOUNT_ADDRESS },
            },
          ]);
      }
      return path;
    },
    appleNotesOn: () => env.BRIEF_APPLE_NOTES_FIXTURE === '1' || env.BRIEF_APPLE_NOTES_FIXTURE === 'states',
    slackSession: () => (env.BRIEF_SLACK_FIXTURE === '1' ? { ...FIXTURE_SESSION } : null),
    slackWebAuth: () => {
      const mode = env.BRIEF_SLACK_WEB_AUTH_FIXTURE;
      if (mode === 'cancelled') return { start: async () => ({ kind: 'cancelled' }) as const, cancel: () => undefined };
      return mode === 'unavailable' ? null : undefined;
    },
    outlookMailMode: () => (outlookMode(env) ? env.BRIEF_OUTLOOK_MAIL_FIXTURE : undefined),
    // One port per mode, so Add Microsoft account (no hint) grants the personal mailbox first, then the work one.
    microsoftAuth: () => {
      const mode = outlookMode(env);
      if (!mode) throw new Error('outlook-mail-fixture-off');
      let auth = microsoftAuths.get(mode);
      if (!auth) {
        const base = fixtureMicrosoftAuth(mode);
        // Every interactive call is a sign-in window or a consent prompt; the e2e hook counts them.
        auth = {
          interactive: (o) => {
            interactiveSignIns++;
            return base.interactive(o);
          },
          silent: (o) => base.silent(o),
        };
        microsoftAuths.set(mode, auth);
      }
      return auth;
    },
    outlookGraphFetch: () =>
      (graphFetch ??= async (input, init) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
        while (gate) await heldUntil(gate.promise, signal);
        // Recorded with the fixture's own ledger entry (both before the request is answered), never after a hold.
        accountLedger.push(ledgerEntry(input, init));
        return (await outlookCompose(input, init, signal)) ?? outlookFixture().fetchImpl(input, init);
      }),
    outlookComposeOutcomes: () => outlookComposeOutcomes(env),
    messagesLauncher: (userData, kind) =>
      env.BRIEF_IMESSAGE_FIXTURE === '1'
        ? async () => {
            // Kind and time only: never a recipient, draft or record.
            appendFileSync(
              join(userData, 'fixture-messages-handoffs.jsonl'),
              JSON.stringify({ kind, at: Date.now() }) + '\n',
              { mode: 0o600 },
            );
          }
        : undefined,
    priorityMatchFixture: (profileRoot) => {
      const path = env.BRIEF_PRIORITY_MATCH_FIXTURE;
      return path ? priorityMatchFixture(path, profileRoot) : null;
    },
    localAskModelFixture: () => {
      const path = env.BRIEF_LOCAL_ASK_MODEL_FIXTURE;
      if (!path || !isAbsolute(path)) return null;
      try {
        const f = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        const text = (k: string): string | null => (typeof f[k] === 'string' ? (f[k] as string) : null);
        const [url, sha256, binaryPath, documentedPath] = ['url', 'sha256', 'binaryPath', 'documentedPath'].map(text);
        if (!url || !sha256 || !binaryPath || !documentedPath || typeof f.bytes !== 'number') return null;
        const externalUrl = text('externalUrl');
        return { url, sha256, bytes: f.bytes, binaryPath, documentedPath, ...(externalUrl ? { externalUrl } : {}) };
      } catch {
        return null;
      }
    },
    obsidianVault: () => {
      const v = env.BRIEF_OBSIDIAN_FIXTURE;
      if (!v || v === '0') return null;
      // The dev wrapper chdirs into the checkout, so the seed resolves there.
      if (v === '1') return join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');
      return isAbsolute(v) ? v : null;
    },
    appleNotesStore(dir) {
      // `states` (complete-uat-ws07 D4) adds the body-state notes (ok, partial, encrypted, source-empty) in a store
      // of its own, so the default store keeps its two notes.
      const states = env.BRIEF_APPLE_NOTES_FIXTURE === 'states';
      const folder = states ? join(dir, 'states') : dir;
      const path = join(folder, 'NoteStore.sqlite');
      if (!existsSync(path)) {
        mkdirSync(folder, { recursive: true });
        makeSourceNoteStore(path, { bodyStates: states }).close();
      }
      return path;
    },
  };
}
