/**
 * The read checks of each browser-session source for the real-account check runner (add-browser-session-sources task
 * 12.3, D10). Each check runs the source's own browser client read-only in the account's page and counts what came
 * back: records of each kind, pages walked, the oldest and newest record date as a date only (YYYYMMDD), and whether
 * each operation passed. No check calls a write method, and each client allows its read calls only.
 *
 * The Apple sources (groups 10 and 11) are `apple-mail`, `apple-contacts`, `apple-calendar` and `apple-notes`, with
 * `provider: 'apple'`; their checks are in `./apple`. The Apple identity comes from the iCloud app's session check
 * (`readSignedInIdentity`).
 */
import type { Page } from 'playwright-core';
import type { BrowserProvider } from '../../../src/shared/web/browserSession';
import { systemClock } from '../../../src/shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../src/shared/node/browser-session/errors';
import { createPacer, PACING, type Pacer } from '../../../src/shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../src/shared/node/browser-session/providerOrigins';
import { readSignedInIdentities } from '../../../src/main/browser-session/signedInIdentities';
import { ItemFaultTally } from '../../../src/connectors/shared/itemGuard';
import { SourceItemError, SourceOutageError, type SetAsideKind } from '../../../src/source/itemErrors';
import { failureCategory, failureScope, isFailureCode } from '../../../src/shared/web/sourceFailureCodes';
import { createGmailBrowserClient } from '../../../src/connectors/gmail/browser/client';
import { createGoogleCalendarBrowserClient } from '../../../src/connectors/google-calendar/browser/client';
import { createGoogleContactsBrowserClient } from '../../../src/connectors/google-contacts/browser/client';
import { mapGoogleContact } from '../../../src/connectors/google-contacts/source-mapper';
import { createGoogleDriveBrowserClient } from '../../../src/connectors/google-drive/browser/client';
import { readOutlookMailCheck } from './outlookMail';
import { readAppleCalendarCheck, readAppleContactsCheck, readAppleMailCheck, readAppleNotesCheck } from './apple';
import { createSlackBrowserWorkspaceSource } from '../../../src/connectors/slack/browser/workspaceSource';
import { createWhatsappBrowserClient } from '../../../src/connectors/whatsapp/browser/client';
import { WHATSAPP_WEB } from '../../../src/connectors/whatsapp/browser/shapes';
import { probeWhatsappInPage, summarizeWhatsappProbe } from './whatsappProbe';
import { CheckRefusedError } from './refusal';
import { describeDomInPage, type DomStructure } from './structure';
import type { ExchangeRecorder, ExchangeSummary } from './network';

/** The source kinds that the runner checks. */
export const CHECK_SOURCE_KINDS = [
  'gmail',
  'google-calendar',
  'google-contacts',
  'google-drive',
  'outlook-mail',
  'slack',
  'whatsapp',
  'apple-mail',
  'apple-contacts',
  'apple-calendar',
  'apple-notes',
] as const;
export type CheckSourceKind = (typeof CHECK_SOURCE_KINDS)[number];

/** The providers that the runner signs in and reads. */
export const CHECK_PROVIDERS = [
  'google',
  'microsoft',
  'slack',
  'whatsapp',
  'apple',
] as const satisfies readonly BrowserProvider[];
export type CheckProvider = (typeof CHECK_PROVIDERS)[number];

export const isCheckSourceKind = (value: string): value is CheckSourceKind =>
  (CHECK_SOURCE_KINDS as readonly string[]).includes(value);
export const isCheckProvider = (value: string): value is CheckProvider =>
  (CHECK_PROVIDERS as readonly string[]).includes(value);

/** The most pages of one list that a check walks. */
export const MAX_PAGES = 5;
/** The most records of one list that a check reads in detail. */
const DETAIL_SAMPLE = 5;
/** The most Slack conversations that a check walks: the most recently active ones. */
const SLACK_WALK_SAMPLE = 3;
/** Small Slack pages, so that a walk of a quiet conversation also reads more than 1 page, and at most 2 of them. */
const SLACK_CHECK_PAGE_LIMIT = 3;
const SLACK_CHECK_MAX_PAGES = 2;
/** Where the Slack check writes the downloaded file: nowhere. The runner writes nothing on disk. */
const NULL_DEVICE = process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/null';
const DAY_MS = 86_400_000;
/** Slack's request pace for a check: the steady pace of the driver (`SLACK_PACE.steady`). */
const SLACK_CHECK_PACE = { history: 20, files: 10, search: 10, meta: 30 } as const;

/** One account that a check reads. Its values stay in memory: the output never holds them. */
export interface CheckAccount {
  provider: CheckProvider;
  accountKey: string;
  /** Google and Microsoft: the address. */
  address?: string;
  /** Slack: the workspace and the signed-in user. */
  team?: string;
  user?: string;
  /** WhatsApp: the digits of the number. */
  digits?: string;
}

/** A date as a number of the form YYYYMMDD (UTC), or null for no valid time. */
export function dateNumber(ms: number): number | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.getUTCFullYear() * 10_000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

/** The counts of a check, with an optional key prefix for each account. Numbers and booleans only. */
export class Tally {
  constructor(
    readonly counts: Record<string, number | boolean> = {},
    private readonly prefix = '',
  ) {}

  scoped(prefix: string): Tally {
    return new Tally(this.counts, `${this.prefix}${prefix}`);
  }

  add(key: string, n = 1): void {
    const name = `${this.prefix}${key}`;
    const known = this.counts[name];
    this.counts[name] = (typeof known === 'number' ? known : 0) + n;
  }

  set(key: string, value: number | boolean): void {
    this.counts[`${this.prefix}${key}`] = value;
  }

  /** An operation passed only when every run of it passed. */
  ok(operation: string, passed: boolean): void {
    const name = `${this.prefix}${operation}_ok`;
    this.counts[name] = (this.counts[name] ?? true) === true && passed;
  }

  /** Keeps the oldest and newest date of `kind`. */
  date(kind: string, ms: number | null | undefined): void {
    const day = ms === null || ms === undefined ? null : dateNumber(ms);
    if (day === null) return;
    const oldest = `${this.prefix}oldest_${kind}`;
    const newest = `${this.prefix}newest_${kind}`;
    const o = this.counts[oldest];
    const n = this.counts[newest];
    if (typeof o !== 'number' || day < o) this.counts[oldest] = day;
    if (typeof n !== 'number' || day > n) this.counts[newest] = day;
  }
}

/** A time in milliseconds from a field that holds milliseconds, seconds, or an ISO text. */
export function timeOf(value: unknown, unit: 'ms' | 's' = 'ms'): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return unit === 's' ? value * 1000 : value;
  if (typeof value === 'string' && value !== '') {
    if (/^\d+(\.\d+)?$/.test(value)) return unit === 's' ? Number(value) * 1000 : Number(value);
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** What a failed operation tells with `--diagnose`. Labels, numbers and structures only. */
export interface Diagnosis {
  operation: string;
  error: string;
  where?: string;
  code?: string;
  status?: number;
  requests: ExchangeSummary[];
  dom?: DomStructure | null;
}

const SAFE_LABEL = /^[A-Za-z][\w.-]{0,63}$/;

/** The class name of an error, and its fixed code label and numeric status when it has them. */
export function errorFacts(error: unknown): Pick<Diagnosis, 'error' | 'where' | 'code' | 'status'> {
  const facts: Pick<Diagnosis, 'error' | 'where' | 'code' | 'status'> = {
    error: error instanceof Error && SAFE_LABEL.test(error.name) ? error.name : 'Error',
  };
  if (error instanceof BrowserNeedsUpdateError) facts.where = error.where;
  if (error && typeof error === 'object') {
    const { code, status } = error as { code?: unknown; status?: unknown };
    if (typeof code === 'string' && SAFE_LABEL.test(code)) facts.code = code;
    if (typeof status === 'number' && Number.isInteger(status)) facts.status = status;
  }
  return facts;
}

/**
 * The product's item rules for 1 account's run (make-source-imports-resilient D2, task 18.4). It is the product's own
 * `ItemFaultTally`, so the check stops where an import stops. It also writes the counts of the report: each read adds
 * `items_read_<kind>`, and each item that the rules set aside adds `set_aside_<kind>_<reason code>`. After the first
 * stop, `check` does not throw again, so that the reads after it are not all stopped by the same faults.
 */
export class CheckFaultTally extends ItemFaultTally {
  private stopped = false;

  constructor(private readonly counts: Tally) {
    super();
  }

  override read(kind: SetAsideKind, count = 1): void {
    super.read(kind, count);
    if (count > 0) this.counts.add(`items_read_${kind}`, count);
  }

  /** `asideKind`: the kind of the set-aside entry when it differs from the kind that the rules count (a Gmail thread). */
  override failed(kind: SetAsideKind, code: string, key: string, asideKind: SetAsideKind = kind): void {
    super.failed(kind, code, key);
    this.counts.add(`set_aside_${asideKind}_${code}`);
  }

  override check(): void {
    if (this.stopped) return;
    try {
      super.check();
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }
}

/** 1 entry of a list page that the item rules set aside: its kind and its reason code. */
export interface ItemFault {
  kind: SetAsideKind;
  code: string;
  key?: string;
}

/** Options of 1 operation that reads 1 item. */
export interface ItemOperation {
  /** The kind of the item. A fault of the item is set aside, and the walk goes on. */
  item?: SetAsideKind;
  /** The item was counted as read before, in its list. */
  counted?: boolean;
  /** The operation is the second try already. Default: a fault of the item is tried once more, as the guard does. */
  retry?: boolean;
}

/** What one account's check run uses. */
export interface SourceRun {
  origins: ProviderOriginSet;
  signal: AbortSignal;
  tally: Tally;
  /** The item rules of this run. Give it to a product read that takes a tally. */
  faults: CheckFaultTally;
  now(): number;
  pacer(provider: CheckProvider): Pacer;
  /**
   * Runs 1 operation: records `<name>_ok`, and on a failure its diagnosis. A lost session ends the run. A fault of 1
   * item (`SourceItemError`, or an item code when `o.item` is given) is tried once more and then set aside. A changed
   * page or an outage is recorded as `<source>_stopped_<category>`.
   */
  op<T>(name: string, run: () => Promise<T>, o?: ItemOperation): Promise<T | undefined>;
  /**
   * Counts 1 list page: `good` items of `kind` and the entries that the rules set aside. It never throws. It returns
   * true when the rules stop the account here: the product then keeps nothing of the page.
   */
  listed(kind: SetAsideKind, good: number, faults: readonly ItemFault[]): boolean;
  /** Prints a structure (names and counts only). Only with `--diagnose`. */
  structure?: (name: string, facts: unknown) => void;
}

/** The category of a failure that stops the account in an import, or null. */
function stopCategory(error: unknown): string | null {
  if (error instanceof BrowserNeedsUpdateError) return 'needs-update';
  if (error instanceof BrowserSignInNeededError) return 'sign-in-needed';
  if (error instanceof SourceOutageError) return failureCategory(error.code);
  return null;
}

/** The fault of 1 item in an error: a `SourceItemError`, or a code of scope `item` of a read of 1 item. */
function itemFaultOf(error: unknown, item: SetAsideKind | undefined): ItemFault | null {
  if (error instanceof SourceItemError) return { kind: error.itemKind, code: error.code };
  if (item === undefined || !error || typeof error !== 'object') return null;
  const { code } = error as { code?: unknown };
  return isFailureCode(code) && failureScope(code) === 'item' ? { kind: item, code } : null;
}

/** The sign-in ends this account's run: every later call would fail the same way. */
export class RunEndedError extends Error {
  constructor() {
    super('the account needs a sign-in');
    this.name = 'RunEndedError';
  }
}

export function createSourceRun(o: {
  page: Page;
  origins: ProviderOriginSet;
  signal: AbortSignal;
  tally: Tally;
  recorder?: ExchangeRecorder;
  /** Receives 1 diagnosis for each failed operation. Only with `--diagnose`. */
  diagnose?: (diagnosis: Diagnosis) => void;
  /** Page-driven sources (WhatsApp) add the page's structure to each diagnosis. */
  pageDriven?: boolean;
  /** Receives a probe's structure (names and counts only). Only with `--diagnose`. */
  structure?: (name: string, facts: unknown) => void;
  now?: () => number;
  /** The source kind: the prefix of `<source>_stopped_<category>`. */
  source?: string;
}): SourceRun {
  const faults = new CheckFaultTally(o.tally);
  const source = o.source ?? 'source';
  /** Records a stop once for each category, and the place of a changed page. */
  const recordStop = (error: unknown): boolean => {
    const category = stopCategory(error);
    if (category === null) return false;
    o.tally.set(`${source}_stopped_${category}`, true);
    if (error instanceof BrowserNeedsUpdateError && SAFE_LABEL.test(error.where))
      o.tally.set(`${source}_stopped_where_${error.where}`, true);
    return true;
  };
  /** Runs the rules' check: a stop is recorded and does not throw. */
  const checkFaults = (): boolean => {
    try {
      faults.check();
      return false;
    } catch (error) {
      if (recordStop(error)) return true;
      throw error;
    }
  };
  return {
    ...(o.structure ? { structure: o.structure } : {}),
    origins: o.origins,
    signal: o.signal,
    tally: o.tally,
    faults,
    now: o.now ?? Date.now,
    pacer: (provider) => createPacer({ ...PACING[provider], clock: systemClock }),
    listed(kind, good, list) {
      faults.read(kind, good + list.length);
      for (const [index, fault] of list.entries())
        faults.failed(kind, fault.code, fault.key ?? `${kind}:${index}`, fault.kind);
      return checkFaults();
    },
    async op(name, run, item = {}) {
      const mark = o.recorder?.mark() ?? 0;
      if (item.item !== undefined && item.counted !== true) faults.read(item.item);
      const tries = item.retry === false ? 1 : 2;
      let error: unknown;
      for (let attempt = 0; attempt < tries; attempt++) {
        try {
          const value = await run();
          o.tally.ok(name, true);
          faults.passed();
          return value;
        } catch (caught) {
          // A refused recipient and an abort end the whole check.
          if (o.signal.aborted || caught instanceof CheckRefusedError) throw caught;
          error = caught;
          // Only a fault of 1 item is tried once more, as the item guard does (`readEach`).
          if (!itemFaultOf(caught, item.item)) break;
        }
      }
      o.tally.ok(name, false);
      o.tally.add('failed_operations');
      const { code } = (error ?? {}) as { code?: unknown };
      if (isFailureCode(code)) o.tally.add(`failed_code_${code}`);
      const fault = itemFaultOf(error, item.item);
      if (fault) {
        faults.failed(fault.kind, fault.code, error instanceof SourceItemError ? (error.itemKey ?? name) : name);
        checkFaults();
      } else recordStop(error);
      if (o.diagnose) {
        const requests = (await o.recorder?.since(mark, 3).catch(() => [])) ?? [];
        const dom =
          o.pageDriven || requests.length === 0
            ? await o.page
                .evaluate(describeDomInPage, { selector: null, depth: 6 })
                .catch((): DomStructure | null => null)
            : undefined;
        o.diagnose({
          operation: name,
          ...errorFacts(error),
          requests,
          ...(dom !== undefined ? { dom } : {}),
        });
      }
      if (error instanceof BrowserSignInNeededError) {
        o.tally.set('sign_in_needed', true);
        throw new RunEndedError();
      }
      return undefined;
    },
  };
}

/**
 * Walks up to `MAX_PAGES` pages of a list. Records `<name>_pages` and `<name>_complete`. With `kind`, each page's items
 * and set-aside entries (`faults`) are counted by the item rules; a page at which the rules stop the account ends the
 * walk, and none of its items is kept.
 */
export async function walkPages<T>(
  run: SourceRun,
  name: string,
  read: (
    token: string | undefined,
  ) => Promise<{ items: readonly T[]; next: string | null | undefined; faults?: readonly ItemFault[] }>,
  kind?: SetAsideKind,
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let token: string | undefined;
  run.tally.set(`${name}_complete`, false);
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await run.op(name, () => read(token));
    if (!result) break;
    if (kind !== undefined && run.listed(kind, result.items.length, result.faults ?? [])) break;
    run.tally.add(`${name}_pages`);
    all.push(...result.items);
    if (!result.next) {
      run.tally.set(`${name}_complete`, true);
      break;
    }
    if (seen.has(result.next)) break;
    seen.add(result.next);
    token = result.next;
  }
  return all;
}

/** Runs in the page: the inbox's unread count in Gmail's page title (`Inbox (12) - …`), or null. A count only. */
const GMAIL_UNREAD_IN_TITLE =
  '(() => { const m = /\\((\\d[\\d,.\\u00a0]*)\\)/.exec(document.title); return m ? Number(m[1].replace(/[^\\d]/g, "")) : null; })()';

/** The count of headers in a Gmail resource's payload (the top part). */
function countHeaders(payload: unknown): number {
  const headers = field(payload, 'headers');
  return Array.isArray(headers) ? headers.length : 0;
}

/** The count of parts with an attachment id in a Gmail resource's payload. */
function countAttachments(part: unknown, depth = 0): number {
  if (depth > 20 || !part || typeof part !== 'object') return 0;
  const own = typeof field(part, 'body', 'attachmentId') === 'string' ? 1 : 0;
  const parts = field(part, 'parts');
  return own + (Array.isArray(parts) ? parts.reduce<number>((n, p) => n + countAttachments(p, depth + 1), 0) : 0);
}

/** The decoded bytes of every part of a Gmail resource's payload. */
function partBytes(part: unknown, depth = 0): number {
  if (depth > 20 || !part || typeof part !== 'object') return 0;
  const size = field(part, 'body', 'size');
  const parts = field(part, 'parts');
  return (
    (typeof size === 'number' ? size : 0) +
    (Array.isArray(parts) ? parts.reduce<number>((n, p) => n + partBytes(p, depth + 1), 0) : 0)
  );
}

const field = (value: unknown, ...path: string[]): unknown => {
  let at = value;
  for (const key of path) at = at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined;
  return at;
};

/** One source of the runner: the provider, the app page that `--observe` loads, and the read check. */
export interface SourceCheckDefinition {
  provider: CheckProvider;
  /** The address of the source's app page for the account. */
  entry(account: CheckAccount, origins: ProviderOriginSet): string;
  /** The source reads the page's rendered content, not answers of calls. */
  pageDriven?: boolean;
  read(page: Page, account: CheckAccount, run: SourceRun): Promise<void>;
}

const app = (origins: ProviderOriginSet, name: string): string => {
  const origin = origins.app[name];
  if (!origin) throw new Error(`the origins have no ${name} app`);
  return origin;
};
const authuser = (account: CheckAccount): string => encodeURIComponent(account.address ?? '');
/** The message ids that the Gmail check listed for each account of this run, by account key. Ids stay in memory. */
const GMAIL_LISTED_IDS = new Map<string, ReadonlySet<string>>();
/** A read of 1 message that its list counted already. */
const LISTED_MESSAGE: ItemOperation = { item: 'message', counted: true };
/** The reason codes that the connectors give to a list entry of another form (`src/shared/web/sourceFailureCodes.ts`). */
const GMAIL_UNREADABLE = 'gmail-message-unreadable';
const GCAL_EVENT_UNREADABLE = 'google-calendar-event-unreadable';
const GCONTACTS_CONTACT_UNREADABLE = 'google-contacts-contact-unreadable';
const GDRIVE_FILE_UNREADABLE = 'google-drive-file-unreadable';
/** Faults of the same kind and code, 1 for each entry of `bad`. */
const faultsOf = (bad: readonly unknown[] | undefined, kind: SetAsideKind, code: string): ItemFault[] =>
  (bad ?? []).map((entry, index) => ({ kind, code, key: `${JSON.stringify(entry)}:${index}` }));

export const SOURCE_CHECKS: Readonly<Record<CheckSourceKind, SourceCheckDefinition>> = {
  gmail: {
    provider: 'google',
    entry: (account, origins) => `${app(origins, 'mail')}/mail/u/?authuser=${authuser(account)}`,
    async read(page, account, run) {
      const options = {
        origins: run.origins,
        pacer: run.pacer('google'),
        signal: run.signal,
        ...(account.address ? { account: account.address } : {}),
      };
      const client = createGmailBrowserClient(page, options);
      const profile = await run.op('profile', () => client.getProfile());
      if (profile) run.tally.set('profile_matches_account', profile.emailAddress.toLowerCase() === account.address);
      // The inbox's unread count in the page title, before and after: a read must not mark anything read.
      const before = await page.evaluate(GMAIL_UNREAD_IN_TITLE).catch(() => null);
      // A list entry of another form is set aside as its message or thread, and counted as 1 message (gmail connector).
      const ids = await walkPages(
        run,
        'list',
        (token) =>
          client.listSourceMessages('-in:spam -in:trash', token).then((p) => ({
            items: p.ids,
            next: p.nextPageToken,
            faults: [
              ...faultsOf(p.bad, 'message', GMAIL_UNREADABLE),
              ...faultsOf(p.badThreads, 'thread', GMAIL_UNREADABLE),
            ],
          })),
        'message',
      );
      run.tally.add('messages_listed', ids.length);
      run.tally.add('messages_distinct', new Set(ids).size);
      // Isolation: each account lists only its own messages, so no listed id is one that an earlier account listed.
      const earlier = [...GMAIL_LISTED_IDS.entries()].filter(([key]) => key !== account.accountKey);
      if (earlier.length > 0)
        run.tally.set('ids_disjoint_from_earlier_accounts', !ids.some((id) => earlier.some(([, s]) => s.has(id))));
      GMAIL_LISTED_IDS.set(account.accountKey, new Set(ids));
      for (const id of ids.slice(0, DETAIL_SAMPLE)) {
        const message = await run.op('message', () => client.getSourceMessage(id), LISTED_MESSAGE);
        if (!message) continue;
        run.tally.add('messages_read');
        run.tally.date('message', timeOf(field(message, 'internalDate')));
        run.tally.add(
          'labels',
          Array.isArray(field(message, 'labelIds')) ? (field(message, 'labelIds') as []).length : 0,
        );
        run.tally.add('message_headers', countHeaders(field(message, 'payload')));
        run.tally.add('attachments', countAttachments(field(message, 'payload')));
        run.tally.add('part_bytes', partBytes(field(message, 'payload')));
      }
      // Attachment metadata: the newest message with a file. Its bytes are not downloaded (the runner writes no file).
      const withFiles = await run.op('attachment_list', () =>
        client.listSourceMessages('has:attachment -in:spam -in:trash'),
      );
      const filed = withFiles?.ids[0];
      if (filed) {
        const message = await run.op('attachment_message', () => client.getSourceMessage(filed), LISTED_MESSAGE);
        if (message) {
          run.tally.set('attachment_message_files', countAttachments(field(message, 'payload')));
          run.tally.set('attachment_message_part_bytes', partBytes(field(message, 'payload')));
        }
      }
      // A message that this client did not list: a fresh client reads its facts through a Message-ID search.
      const unlisted = ids[DETAIL_SAMPLE] ?? ids[0];
      if (unlisted) {
        const alone = createGmailBrowserClient(page, options);
        const message = await run.op('detail', () => alone.getSourceMessage(unlisted), LISTED_MESSAGE);
        if (message)
          run.tally.set('detail_labels', ((field(message, 'labelIds') as unknown[] | undefined) ?? []).length);
      }
      const history = await run.op('history', () => client.sourceHistory(String(Math.floor(run.now() - 7 * DAY_MS))));
      if (history) {
        run.tally.add('history_messages', history.ids.length);
        run.tally.set('history_has_next', history.nextPageToken !== undefined);
      }
      const muted = await run.op('muted', () => client.readMutedThreadPage(null, run.signal));
      if (muted) run.tally.add('muted_threads', muted.threadIds.length);
      await page.evaluate('location.hash = "#inbox"').catch(() => undefined);
      await page.waitForTimeout(4_000).catch(() => undefined);
      const after = await page.evaluate(GMAIL_UNREAD_IN_TITLE).catch(() => null);
      if (typeof before === 'number') run.tally.set('inbox_unread_before', before);
      if (typeof after === 'number') run.tally.set('inbox_unread_after', after);
      if (typeof before === 'number' && typeof after === 'number')
        run.tally.set('inbox_unread_not_lower', after >= before);
    },
  },
  'google-calendar': {
    provider: 'google',
    entry: (account, origins) => `${app(origins, 'calendar')}/calendar/r?authuser=${authuser(account)}`,
    async read(page, account, run) {
      const client = createGoogleCalendarBrowserClient(page, {
        origins: run.origins,
        pacer: run.pacer('google'),
        signal: run.signal,
        account: account.address ?? '',
      });
      const calendars = await walkPages(run, 'calendars', (token) =>
        client.listCalendars(token).then((p) => ({ items: p.items, next: p.nextPageToken })),
      );
      run.tally.add('calendars', calendars.length);
      const primary = await run.op('primary', () => client.primaryCalendar());
      if (!primary) return;
      run.tally.set('primary_matches_account', primary.id.toLowerCase() === account.address);
      const now = run.now();
      const events = await walkPages(
        run,
        'events',
        (token) =>
          client
            .listEvents(primary.id, {
              // A year back: more than 1 page of 250 occurrences on a busy calendar.
              timeMin: now - 365 * DAY_MS,
              timeMax: now + 30 * DAY_MS,
              ...(token ? { pageToken: token } : {}),
            })
            .then((p) => ({
              items: p.items,
              next: p.nextPageToken,
              faults: faultsOf(p.bad, 'event', GCAL_EVENT_UNREADABLE),
            })),
        'event',
      );
      run.tally.add('events', events.length);
      run.tally.add('events_distinct', new Set(events.map((event) => event.id)).size);
      for (const event of events)
        run.tally.date('event', timeOf(field(event, 'start', 'dateTime') ?? field(event, 'start', 'date')));
      // Recurring occurrences: each id is the series id and the original start (`<series>_<start>`), as the REST path.
      const occurrences = events.filter((event) => typeof event.recurringEventId === 'string');
      run.tally.add('recurring_occurrences', occurrences.length);
      run.tally.add(
        'occurrence_ids_of_series',
        occurrences.filter((event) => event.id.startsWith(`${event.recurringEventId}_`)).length,
      );
      const series = [...new Set(occurrences.map((event) => event.recurringEventId as string))];
      run.tally.add('series', series.length);
      for (const id of series.slice(0, 2)) {
        const master = await run.op('series_master', () => client.getSeries(primary.id, id), { item: 'series' });
        if (master) run.tally.add('series_rules', master.recurrence.length);
      }
      // The sync proof of task 15.4: the changes of the last 7 days, with the cancelled events among them.
      const changed = await walkPages(
        run,
        'changes',
        (token) =>
          client
            .listEvents(primary.id, {
              timeMin: now - 365 * DAY_MS,
              timeMax: now + 365 * DAY_MS,
              updatedMin: now - 7 * DAY_MS,
              ...(token ? { pageToken: token } : {}),
            })
            .then((p) => ({
              items: p.items,
              next: p.nextPageToken,
              faults: faultsOf(p.bad, 'event', GCAL_EVENT_UNREADABLE),
            })),
        'event',
      );
      run.tally.add('changed_events', changed.length);
      run.tally.add('cancelled_events', changed.filter((event) => field(event, 'status') === 'cancelled').length);
    },
  },
  'google-contacts': {
    provider: 'google',
    entry: (account, origins) => `${app(origins, 'contacts')}/?authuser=${authuser(account)}`,
    async read(page, account, run) {
      const client = createGoogleContactsBrowserClient(page, {
        origins: run.origins,
        pacer: run.pacer('google'),
        signal: run.signal,
        account: account.address ?? '',
      });
      let syncToken: string | null = null;
      const people = await walkPages(
        run,
        'people',
        (token) =>
          client.listConnections(token ? { pageToken: token } : {}).then((p) => {
            syncToken = p.nextSyncToken;
            return {
              items: p.connections,
              next: p.nextPageToken,
              faults: faultsOf(p.bad, 'contact', GCONTACTS_CONTACT_UNREADABLE),
            };
          }),
        'contact',
      );
      run.tally.add('connections', people.length);
      run.tally.add('connections_distinct', new Set(people.map((person) => field(person, 'resourceName'))).size);
      // The fields that the payload needs, and the payload that the mapper builds from each card.
      for (const key of ['names', 'emailAddresses', 'phoneNumbers', 'organizations', 'memberships'] as const)
        run.tally.add(`with_${key}`, people.filter((person) => Array.isArray(field(person, key))).length);
      run.tally.add(
        'with_contact_update_time',
        people.filter((person) =>
          ((field(person, 'metadata', 'sources') as unknown[] | undefined) ?? []).some(
            (source) => field(source, 'type') === 'CONTACT' && typeof field(source, 'updateTime') === 'string',
          ),
        ).length,
      );
      let mapped = 0;
      for (const person of people) {
        try {
          mapGoogleContact(person, 'US');
          mapped++;
        } catch {
          run.tally.add('unmapped_connections');
          // The connector sets aside a card that the mapper refuses (review M6). The list counted its read.
          run.listed('contact', 0, [{ kind: 'contact', code: GCONTACTS_CONTACT_UNREADABLE }]);
        }
      }
      run.tally.add('mapped_connections', mapped);
      const token: string | null = syncToken;
      // A browser full read gives no change point (`browser-full:`): the removal proof of task 15.4 needs a real one.
      const realSyncToken = token !== null && !(token as string).startsWith('browser-full:');
      run.tally.set('sync_token', realSyncToken);
      if (realSyncToken) {
        const changes = await run.op('changes', () => client.listConnections({ syncToken: token as string }));
        if (changes) {
          run.tally.add('changed_connections', changes.connections.length);
          run.tally.add(
            'removed_connections',
            changes.connections.filter((person) => field(person, 'metadata', 'deleted') === true).length,
          );
        }
      }
      const groups = await walkPages(run, 'groups', (pageToken) =>
        client
          .readContactGroupsPage({ ...(pageToken ? { pageToken } : {}), signal: run.signal })
          .then((p) => ({ items: p.contactGroups, next: p.nextPageToken })),
      );
      run.tally.add('groups', groups.length);
    },
  },
  'google-drive': {
    provider: 'google',
    entry: (account, origins) => `${app(origins, 'drive')}/drive/my-drive?authuser=${authuser(account)}`,
    async read(page, account, run) {
      const client = createGoogleDriveBrowserClient(page, {
        origins: run.origins,
        pacer: run.pacer('google'),
        signal: run.signal,
        account: account.address ?? '',
      });
      const drives = await walkPages(run, 'drives', (token) =>
        client.listDrives(token).then((p) => ({ items: p.drives, next: p.nextPageToken })),
      );
      run.tally.add('shared_drives', drives.length);
      const files = await walkPages(
        run,
        'files',
        (token) =>
          client.listFiles({ corpus: 'user', pageSize: 100, ...(token ? { pageToken: token } : {}) }).then((p) => ({
            items: p.files,
            next: p.nextPageToken,
            faults: faultsOf(p.bad, 'file', GDRIVE_FILE_UNREADABLE),
          })),
        'file',
      );
      run.tally.add('files', files.length);
      run.tally.add('files_distinct', new Set(files.map((file) => file.id)).size);
      for (const file of files) run.tally.date('file', timeOf(file.modifiedTime));
      // The metadata that the payload needs.
      for (const key of ['modifiedTime', 'owners', 'parents', 'webViewLink', 'version', 'thumbnailLink'] as const)
        run.tally.add(`with_${key}`, files.filter((file) => file[key] !== undefined).length);
      run.tally.add(
        'binary_files_with_size',
        files.filter((file) => !file.mimeType.startsWith('application/vnd.google-apps.') && file.size !== undefined)
          .length,
      );
      const drive = drives[0];
      if (drive) {
        const inDrive = await run.op('drive_files', () =>
          client.listFiles({ corpus: 'drive', driveId: drive.id, pageSize: 100 }),
        );
        if (inDrive) {
          run.tally.add('drive_files', inDrive.files.length);
          run.listed('file', inDrive.files.length, faultsOf(inDrive.bad, 'file', GDRIVE_FILE_UNREADABLE));
        }
      }
      // A thumbnail: its bytes are counted, not kept.
      const thumbed = files.find((file) => file.thumbnailLink !== undefined);
      if (thumbed) {
        const thumbnail = await run.op('thumbnail', () => client.thumbnailBytes(thumbed.id));
        if (thumbnail) run.tally.set('thumbnail_bytes', thumbnail.bytes.length);
      }
      // 1 Doc export and 1 file download (under 1 MB) by browser download. Only counts and the type of the first bytes
      // leave the read; the content is dropped at once. The reads after these prove that the page kept the app.
      const MEDIA_MAX_BYTES = 1_000_000;
      const doc = files.find((file) => file.mimeType === 'application/vnd.google-apps.document');
      if (doc) {
        const exported = await run.op('export', () => client.exportText(doc.id, 'text/plain', MEDIA_MAX_BYTES), {
          item: 'file',
          counted: true,
        });
        if (exported) {
          run.tally.set('export_bytes', Buffer.byteLength(exported.text, 'utf8'));
          run.tally.set('export_truncated', exported.truncated);
          run.tally.set(
            'export_is_text',
            !exported.text.includes('\uFFFD') && !/^\s*<(!doctype|html)/i.test(exported.text),
          );
        }
      }
      const binary = files.find(
        (file) =>
          !file.mimeType.startsWith('application/vnd.google-apps.') &&
          Number(file.size) > 0 &&
          Number(file.size) < MEDIA_MAX_BYTES,
      );
      if (binary) {
        const downloaded = await run.op('download', () => client.downloadBytes(binary.id, MEDIA_MAX_BYTES), {
          item: 'file',
          counted: true,
        });
        if (downloaded) {
          const head = downloaded.bytes.subarray(0, 64).toString('latin1').trimStart().toLowerCase();
          run.tally.set('download_bytes', downloaded.bytes.length);
          run.tally.set('download_size_matches', downloaded.bytes.length === Number(binary.size));
          run.tally.set('download_is_page', head.startsWith('<!doctype html') || head.startsWith('<html'));
        }
      }
      const start = await run.op('start_token', () => client.startPageToken());
      if (start === undefined) return;
      const changes = await run.op('changes', () => client.listChanges(start));
      if (changes) {
        run.listed('file', changes.changes.length, faultsOf(changes.bad, 'file', GDRIVE_FILE_UNREADABLE));
        run.tally.add('changes', changes.changes.length);
        run.tally.add('removed_changes', changes.changes.filter((change) => change.removed).length);
        run.tally.set('changes_next_token', changes.newStartPageToken !== null);
      }
    },
  },
  'outlook-mail': {
    provider: 'microsoft',
    entry: (account, origins) =>
      `${app(origins, 'mail')}/mail/?login_hint=${encodeURIComponent(account.address ?? '')}`,
    // The Outlook read check has its own module (`outlookMail.ts`).
    read: (page, account, run) => readOutlookMailCheck(page, account, run),
  },
  slack: {
    provider: 'slack',
    entry: (account, origins) => `${app(origins, 'client')}/client/${encodeURIComponent(account.team ?? '')}`,
    async read(page, account, run) {
      const options = {
        origins: run.origins,
        pacer: run.pacer('slack'),
        signal: run.signal,
        team: account.team ?? '',
        user: account.user ?? '',
        pageLimit: SLACK_CHECK_PAGE_LIMIT,
        maxHistoryPages: SLACK_CHECK_MAX_PAGES,
      };
      const source = createSlackBrowserWorkspaceSource(page, options);
      const ro = { signal: run.signal, tally: run.faults };
      /** An operation without a value: true when it passed. */
      const passed = (work: Promise<unknown>): Promise<true> => work.then(() => true);
      /** The unread state before and after the check: a read must not change it. */
      const unread = (label: string): void => {
        const catalog = source.view().catalog();
        run.tally.set(`unread_conversations_${label}`, catalog.filter((row) => row.has_unreads === 1).length);
        run.tally.set(
          `mentions_${label}`,
          catalog.reduce((sum, row) => sum + (row.mention_count ?? 0), 0),
        );
      };
      await run.op('catalog', () => source.readCatalog(SLACK_CHECK_PACE, ro));
      if (await run.op('counts', () => passed(source.readCounts(SLACK_CHECK_PACE, ro)))) unread('before');
      await run.op('emoji', () => source.readEmojiList(SLACK_CHECK_PACE, ro));
      if (await run.op('suggestions', () => passed(source.readSuggestions(SLACK_CHECK_PACE, ro))))
        run.tally.add('suggested_conversations', source.held.suggestions.size);
      const followed = await run.op('followed_threads', () => source.readFollowedThreads('', SLACK_CHECK_PACE));
      if (followed) {
        run.tally.add('followed_threads', followed.threads);
        run.tally.add('followed_threads_pages', followed.pages);
      }
      const since = String(Math.floor((run.now() - 30 * DAY_MS) / 1000));
      let view = await run.op('view', async () => source.view());
      if (!view) return;
      const catalog = view.catalog();
      run.tally.add('conversations', catalog.length);
      run.tally.add('member_conversations', catalog.filter((row) => row.is_member === 1).length);
      run.tally.add('counts_only', view.countsOnly().length);
      run.tally.add('custom_emoji', view.emoji().length);
      // The most recently active conversations, by the latest message that the unread counts name.
      const targets = catalog
        .filter((row) => row.is_member === 1 && row.is_archived === 0 && (row.latest ?? '') > since)
        .sort((a, b) => ((a.latest ?? '') < (b.latest ?? '') ? 1 : -1))
        .slice(0, SLACK_WALK_SAMPLE)
        .map((row) => ({ id: row.conversation_id, since }));
      view.close();
      run.tally.add('walk_targets', targets.length);
      if (targets.length === 0) return;
      const pages = new Map<string, number>();
      // The walk counts each conversation and each message as 1 read in the run's tally.
      const walked = await run.op('walk', () =>
        source.walk(targets, SLACK_CHECK_PACE, {
          signal: run.signal,
          tally: run.faults,
          onProgress: (p) => {
            if (p.phase === 'page' && p.conversationId)
              pages.set(p.conversationId, (pages.get(p.conversationId) ?? 0) + 1);
          },
          onThreadError: () => run.tally.add('thread_errors'),
          onConversationError: () => run.tally.add('conversation_errors'),
        }),
      );
      if (walked) {
        run.tally.add(
          'walk_pages',
          [...pages.values()].reduce((sum, n) => sum + n, 0),
        );
        run.tally.set('walk_min_pages', Math.min(...targets.map((t) => pages.get(t.id) ?? 0)));
      }
      const sweep = await run.op('thread_sweep', () =>
        passed(
          source.searchThreadReplies(
            targets.map((t) => ({ conversation: t.id, after_ts: since })),
            SLACK_CHECK_PACE,
          ),
        ),
      );
      view = await run.op('view', async () => source.view());
      if (!view) return;
      let file: string | null = null;
      for (const target of targets) {
        const messages = view.messagesAfter(target.id, since, null, account.user ?? '', 1_000);
        run.tally.add('messages', messages.length);
        run.tally.add('thread_replies', messages.filter((m) => m.thread_ts !== null && m.thread_ts !== m.ts).length);
        run.tally.add('threads', messages.filter((m) => m.thread_ts === m.ts && m.reply_count > 0).length);
        for (const message of messages) {
          run.tally.date('message', timeOf(message.ts, 's'));
          const files = view.files(target.id, message.ts);
          run.tally.add('files', files.length);
          file ??= files.find((f) => f.downloadable === 1)?.file_id ?? null;
        }
        if (sweep) run.tally.add('thread_sweep_hits', view.sweepHits(target.id, '').length);
      }
      run.tally.add(
        'users',
        view.seenUserIds(
          targets.map((t) => t.id),
          account.user ?? '',
        ).length,
      );
      view.close();
      // 1 file, by its id only: a source that holds nothing reads its address through `files.info` first.
      if (file) {
        const fileId = file;
        const fresh = createSlackBrowserWorkspaceSource(page, options);
        const got = await run.op('file', () => fresh.downloadFile(fileId, NULL_DEVICE, SLACK_CHECK_PACE));
        if (got) run.tally.add('file_bytes', got.size);
      }
      if (await run.op('counts_after', () => passed(source.readCounts(SLACK_CHECK_PACE, ro)))) unread('after');
    },
  },
  whatsapp: {
    provider: 'whatsapp',
    pageDriven: true,
    entry: (_account, origins) => `${app(origins, 'web')}/`,
    async read(page, account, run) {
      const client = createWhatsappBrowserClient(page, {
        origins: run.origins,
        pacer: run.pacer('whatsapp'),
        signal: run.signal,
        ownJid: `${account.digits ?? ''}@s.whatsapp.net`,
      });
      // Read receipts: the check opens only the user's own "message yourself" chat, and never a chat with an unread
      // count. The collector's own rule (open a changed chat) is not used here.
      await run.op('sync', () =>
        client.sync({
          signal: run.signal,
          tally: run.faults,
          open: (chat) => chat.self === true && chat.unread !== true,
        }),
      );
      // Where the page keeps a chat's mute and a message's star: names and counts only, nothing is clicked.
      const probe = await run.op('probe_mute_star', () =>
        page.evaluate(probeWhatsappInPage, {
          fiber: WHATSAPP_WEB.reactFiberPrefix,
          row: WHATSAPP_WEB.chatRow,
          cell: WHATSAPP_WEB.chatRowCell,
          messageRow: WHATSAPP_WEB.messageRow,
          now: run.now(),
        }),
      );
      if (probe) {
        const summary = summarizeWhatsappProbe(probe);
        for (const [key, n] of Object.entries(summary.counts)) run.tally.set(key, n);
        run.structure?.('whatsapp_mute_star', summary.structure);
      }
      const view = await run.op('view', async () => client.view());
      if (!view) return;
      try {
        const chats = view.pageChats?.() ?? [];
        run.tally.add('chats', chats.length);
        run.tally.add('direct_chats', chats.filter((chat) => chat.kind === 'dm').length);
        run.tally.add('group_chats', chats.filter((chat) => chat.kind === 'group').length);
        run.tally.add('unread_chats', chats.filter((chat) => chat.unread === true).length);
        run.tally.add('own_chats', chats.filter((chat) => chat.self === true).length);
        // The client's own mute and star reads: counts only.
        const mutes = view.chatPreferences('', 5_000);
        run.tally.add('mute_read_chats', mutes.length);
        run.tally.add('muted_always_chats', mutes.filter((m) => m.state === 'permanent').length);
        run.tally.add('muted_until_chats', mutes.filter((m) => m.state === 'until').length);
        const observed = view.starObservations?.() ?? [];
        const stars = observed.filter((s) => !s.heldOnly);
        run.tally.add('star_read_messages', stars.length);
        run.tally.add('starred_read_messages', stars.filter((s) => s.starred).length);
        // The stars of the chat list's loaded messages, read with no chat opened.
        const listed = observed.filter((s) => s.heldOnly);
        run.tally.add('star_list_messages', listed.length);
        run.tally.add('starred_list_messages', listed.filter((s) => s.starred).length);
        run.tally.add('star_list_chats', new Set(listed.map((s) => s.chatJid)).size);
        run.tally.add('opened_chats', chats.filter((chat) => chat.readAt !== undefined).length);
        run.tally.add('opened_unread_chats', chats.filter((chat) => chat.readAt !== undefined && chat.unread).length);
        for (const chat of chats) {
          const messages = view.chatMessages?.(chat.jid) ?? [];
          run.tally.add('messages', messages.length);
          run.tally.add('messages_from_me', messages.filter((m) => m.from_me === 1).length);
          run.tally.add('media_messages', messages.filter((m) => m.media_type !== null).length);
          run.tally.add('quoted_messages', messages.filter((m) => m.quoted_msg_id !== null).length);
          run.tally.add('reactions', view.reactions(chat.jid).length);
          for (const message of messages) run.tally.date('message', timeOf(message.ts, 's'));
        }
        run.tally.add('deleted_markers', view.tombstones().length);
        run.tally.add('edited_messages', view.edited().length);
        run.tally.add('chat_spans', view.chatSpans().length);
      } finally {
        view.close();
      }
    },
  },
  // The Apple sources (groups 10 and 11): the iCloud web app of the 1 Apple Account. Their checks are in `apple.ts`.
  'apple-mail': {
    provider: 'apple',
    entry: (_a, origins) => `${app(origins, 'icloud')}/mail/`,
    read: readAppleMailCheck,
  },
  'apple-contacts': {
    provider: 'apple',
    entry: (_a, origins) => `${app(origins, 'icloud')}/contacts/`,
    read: readAppleContactsCheck,
  },
  'apple-calendar': {
    provider: 'apple',
    entry: (_a, origins) => `${app(origins, 'icloud')}/calendar/`,
    read: readAppleCalendarCheck,
  },
  'apple-notes': {
    provider: 'apple',
    entry: (_a, origins) => `${app(origins, 'icloud')}/notes/`,
    read: readAppleNotesCheck,
  },
};

/** The account named by an `--account` value: an address, a Slack team or `slack:<team>:<user>`, or a number. */
export function parseAccountValue(provider: CheckProvider, value: string): Partial<CheckAccount> | null {
  const v = value.trim();
  switch (provider) {
    case 'google':
    case 'microsoft':
    case 'apple': {
      const address = (v.includes(':') ? v.slice(v.lastIndexOf(':') + 1) : v).toLowerCase();
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? { address } : null;
    }
    case 'slack': {
      const m = /^(?:slack:)?(T[A-Z0-9]{2,})(?::(U[A-Z0-9]{2,}|W[A-Z0-9]{2,}))?$/.exec(v);
      return m ? { team: m[1]!, ...(m[2] ? { user: m[2] } : {}) } : null;
    }
    case 'whatsapp': {
      const m = /^(?:whatsapp:)?\+?([1-9]\d{5,14})$/.exec(v.replace(/[\s-]/g, ''));
      return m ? { digits: m[1]! } : null;
    }
  }
}

const accountKeyOf = (provider: CheckProvider, a: Partial<CheckAccount>): string =>
  provider === 'slack'
    ? `slack:${a.team ?? ''}:${a.user ?? ''}`
    : provider === 'whatsapp'
      ? `whatsapp:+${a.digits ?? ''}`
      : (a.address ?? '');

/**
 * The signed-in accounts of `provider` in the profile, up to `want`: Google through its `/mail/u/<n>/` pages, Slack
 * through the workspaces that its client holds, and the signed-in account of Microsoft, WhatsApp and Apple. The product's
 * own reader does the reads (`readSignedInIdentities`).
 */
export async function discoverAccounts(
  page: Page,
  provider: CheckProvider,
  origins: ProviderOriginSet,
  want: number,
  timeoutMs?: number,
): Promise<CheckAccount[]> {
  const identities = await readSignedInIdentities(page, provider, origins, {
    max: want,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  return identities.slice(0, want).flatMap((identity): CheckAccount[] => {
    const key = identity.accountKey;
    switch (provider) {
      case 'google':
      case 'apple':
        return [{ provider, accountKey: key, address: key }];
      case 'microsoft':
        return [{ provider, accountKey: key, address: key.includes(':') ? key.slice(key.indexOf(':') + 1) : key }];
      case 'whatsapp': {
        const digits = /(\d{6,15})$/.exec(key)?.[1];
        return digits ? [{ provider, accountKey: key, digits }] : [];
      }
      case 'slack': {
        const [, team, user] = /^slack:([^:]+):(.+)$/.exec(key) ?? [];
        return team && user ? [{ provider, accountKey: key, team, user }] : [];
      }
    }
  });
}

/** The accounts to check: the `--account` values, filled from the discovered accounts, or the discovered ones. */
export function chooseAccounts(
  provider: CheckProvider,
  explicit: readonly string[],
  discovered: readonly CheckAccount[],
  want: number,
): { accounts: CheckAccount[]; unresolved: number } {
  if (explicit.length === 0) return { accounts: discovered.slice(0, want), unresolved: 0 };
  const accounts: CheckAccount[] = [];
  let unresolved = 0;
  for (const value of explicit) {
    const parsed = parseAccountValue(provider, value);
    if (!parsed) {
      unresolved += 1;
      continue;
    }
    const match =
      provider === 'slack'
        ? discovered.find((a) => a.team === parsed.team && (!parsed.user || a.user === parsed.user))
        : discovered.find((a) => accountKeyOf(provider, a) === accountKeyOf(provider, { ...a, ...parsed }));
    const account: Partial<CheckAccount> = { ...match, ...parsed };
    if (provider === 'slack' && !account.user) {
      unresolved += 1;
      continue;
    }
    accounts.push({ ...account, provider, accountKey: accountKeyOf(provider, account) });
  }
  return { accounts, unresolved };
}
