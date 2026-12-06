/**
 * Settings by brand, then account, then app (tighten-manuscript-design,
 * specs/settings-brand-accounts). A pure view model over the status Settings
 * already reads (`brief:listConnectorStatus`): it regroups, it adds no state.
 *
 * - Google: one block per Google account (`accounts[].key`, the address),
 *   with an app row each for Gmail, Calendar, Contacts and Drive.
 * - Apple: a "This Mac" row per app (Apple apps connect for the whole Mac),
 *   then one block per Apple Calendar account (`accounts[]`) and per Apple
 *   Mail or Notes account (`retainedAccounts[]`). Accounts from different
 *   apps are never merged: Brief stores no identifier they share, and a
 *   similar name is not one (the same rule as Contacts).
 * - WhatsApp, Obsidian and Slack: one block per number, vault or workspace, one app each.
 *
 * A pending keep or delete operation is attached to the block that holds one
 * of its source accounts, else shown on the brand page.
 */
import { platformCapabilities, type PlatformId } from '../../../shared/web/platformCapabilities';
import type { ConnectorState, Preferences } from '../../../shared/web/types.js';
import { SOURCE_BRANDS, appName, isBrandId, type BrandId } from '../../../shared/web/sourceBrands.js';
import { accountGroupKey } from '../../../shared/web/accountGroups.js';
import { SOURCE_DESCRIPTORS, isDescriptorSource, type SourceKind } from '../../../shared/web/sourceDescriptors.js';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus.js';
import type { ImportProgressView, ListNoun, SlowReason } from '../../../shared/web/importProgress.js';
import { assertNever } from '../../../shared/web/assertNever.js';
import type { StatusMarkKind } from '../components/StatusMark.js';
import { GOOGLE_ACCOUNT_STATE, GOOGLE_COUNT_NOUN, type GoogleAccountState } from './googleAccountStates.js';
import { MICROSOFT_ACCOUNT_STATE } from './microsoftAccountStates.js';
import { WHATSAPP_ACCOUNT_STATE } from '../components/whatsapp/WhatsappAccountRows.js';
import { OBSIDIAN_VAULT_STATE } from '../components/obsidian/ObsidianSettings.js';
import { SLACK_ACCOUNT_STATE } from '../components/slack/SlackAccountRows.js';
import { connectorCopy } from './connectorCopy.js';

export type Account = NonNullable<ConnectorState['accounts']>[number];
export type RetainedAccount = NonNullable<ConnectorState['retainedAccounts']>[number];
export type PendingOperation = NonNullable<ConnectorState['pendingRetention']>[number];

export const BRIEF_SECTIONS = [
  { id: 'general', label: 'Preferences' },
  { id: 'search-and-assistant', label: 'Search and Assistant' },
  // refresh-people-and-suggest-groups D3: automatic Group suggestions and their own instructions.
  { id: 'people', label: 'People' },
] as const;
export type BriefSection = (typeof BRIEF_SECTIONS)[number]['id'];
export type SettingsSection = BriefSection | BrandId;

/** The page a `/settings/<section>` address opens; anything unknown opens General. */
export function settingsSection(param: string | undefined, platform: PlatformId = 'darwin'): SettingsSection {
  if (param === 'ask' || param === 'search') return 'search-and-assistant';
  if (
    isBrandId(param) &&
    !SOURCE_BRANDS.find((b) => b.id === param)?.apps.some((app) =>
      platformCapabilities(platform).sources.includes(app.source),
    )
  )
    return 'general';
  if (param && (BRIEF_SECTIONS.some((section) => section.id === param) || isBrandId(param)))
    return param as SettingsSection;
  return 'general';
}

/** The states an Apple Calendar account can be in (the others are Google's, WhatsApp's or Obsidian's). */
type CalendarAccountState = Exclude<
  Account['state'],
  'scope-missing' | 'reconnect-needed' | 'paused' | 'link-lost' | 'unavailable' | 'replaced' | 'admin-approval-needed'
>;
/** What each Apple Calendar account says about itself. */
export const CALENDAR_ACCOUNT_STATE: Record<CalendarAccountState, string> = {
  connected: 'Importing',
  importing: 'Importing now…',
  interrupted: 'Import unfinished; Brief continues on next launch',
  available: 'On this Mac, not imported',
  'disconnected-retained': 'Disconnected; imported events kept',
  'cleanup-pending': 'Deleting imported events…',
  'permission-denied': 'Calendar access needed',
  'account-missing': 'Not on this Mac right now; imported events kept',
};

/** One source of one account (or, for an Apple app, of this Mac). */
export interface AppEntry {
  source: SourceKind;
  /** What the source is called inside its brand ("Mail", "Calendar"). */
  app: string;
  /** The source's own status row. */
  state: ConnectorState;
  /** The account's entry in `state.accounts`, when the source lists accounts. */
  account: Account | null;
  /** Only generated for an app with no reported account. */
  synthetic?: boolean;
  /** An Apple Mail or Notes account (`state.retainedAccounts`). */
  retained: RetainedAccount | null;
  /** Apple's "This Mac" rows: the app's pending operations that no account block holds. */
  pending?: PendingEntry[];
}

export interface PendingEntry {
  source: SourceKind;
  op: PendingOperation;
}

export interface AccountBlock {
  /** Stable within the brand: the account key, or the source and id for an Apple app-account. */
  key: string;
  title: string;
  /** What kind of account it is, in Small ("Calendar account", the vault's path). */
  detail: string | null;
  apps: AppEntry[];
  members: Array<{ source: SourceKind; accountId: string }>;
  summary: { kind: StatusMarkKind; text: string };
  pending: PendingEntry[];
}

export interface BrandView {
  id: BrandId;
  label: string;
  /** The brand's source status rows, in the brand's app order. */
  statuses: ConnectorState[];
  /** Apple only: one row per app, for the whole Mac. */
  mac: AppEntry[];
  blocks: AccountBlock[];
  /** Pending operations no block holds. */
  pending: PendingEntry[];
  summary: { kind: StatusMarkKind; text: string };
  /** Apple source-level state without a known account's fault. */
  deviceSummary?: { kind: StatusMarkKind; text: string };
}

/** The mark and words one app row shows. */
export function appStatus(entry: AppEntry): { kind: StatusMarkKind; text: string } {
  if (entry.retained) {
    const r = entry.retained;
    if (r.cleanup === 'pending') return { kind: 'busy', text: 'Deleting imported data…' };
    if (r.enabled && entry.state.status === 'permission-denied')
      return { kind: 'need', text: permissionNeed(entry.source) };
    if (r.enabled && entry.state.status === 'error') return { kind: 'err', text: entry.state.error ?? 'Unavailable' };
    return {
      kind: r.enabled ? 'on' : 'off',
      text: `${r.enabled ? 'Connected' : 'Disconnected; imported data kept'} · ${count(r.count, 'imported')}`,
    };
  }
  if (entry.account) {
    const a = entry.account;
    let words: string;
    let noun: string;
    switch (entry.source) {
      case 'gmail':
      case 'google-calendar':
      case 'google-contacts':
      case 'google-drive':
        words = GOOGLE_ACCOUNT_STATE[a.state as GoogleAccountState] ?? a.state;
        noun = GOOGLE_COUNT_NOUN[entry.source];
        break;
      case 'outlook-mail':
        words = MICROSOFT_ACCOUNT_STATE[a.state] ?? a.state;
        noun = 'messages';
        break;
      case 'whatsapp':
        words = WHATSAPP_ACCOUNT_STATE[a.state] ?? a.state;
        noun = 'messages';
        break;
      case 'obsidian':
        words = OBSIDIAN_VAULT_STATE[a.state] ?? a.state;
        noun = 'notes';
        break;
      case 'slack':
        words = SLACK_ACCOUNT_STATE[a.state] ?? a.state;
        noun = 'messages';
        break;
      case 'apple-calendar':
        words =
          a.state === 'connected' ? 'Connected' : (CALENDAR_ACCOUNT_STATE[a.state as CalendarAccountState] ?? a.state);
        noun = 'events';
        break;
      case 'apple-mail':
        words =
          a.state === 'connected' ? 'Connected' : (CALENDAR_ACCOUNT_STATE[a.state as CalendarAccountState] ?? a.state);
        noun = 'messages';
        break;
      case 'apple-notes':
        words =
          a.state === 'connected' ? 'Connected' : (CALENDAR_ACCOUNT_STATE[a.state as CalendarAccountState] ?? a.state);
        noun = 'notes';
        break;
      case 'apple-contacts':
        words =
          a.state === 'connected' ? 'Connected' : (CALENDAR_ACCOUNT_STATE[a.state as CalendarAccountState] ?? a.state);
        noun = 'contacts';
        break;
      case 'imessage':
        words =
          a.state === 'connected' ? 'Connected' : (CALENDAR_ACCOUNT_STATE[a.state as CalendarAccountState] ?? a.state);
        noun = 'messages';
        break;
      default:
        return assertNever(entry.source);
    }
    return { kind: accountKind(a.state), text: a.count > 0 ? `${words} · ${count(a.count, noun)}` : words };
  }
  const s = entry.state;
  if (s.cleanup === 'pending') return { kind: 'busy', text: 'Deleting imported data…' };
  if (s.status === 'connected') return { kind: 'on', text: 'Connected' };
  if (s.status === 'permission-denied') return { kind: 'need', text: connectorCopy(s.id).deniedPill };
  if (s.status === 'error') return { kind: 'err', text: s.error ?? 'Error' };
  if (s.retainedData) return { kind: 'off', text: 'Disconnected; imported data kept' };
  return { kind: 'off', text: 'Not connected' };
}

// ─── Import progress (show-import-progress D5, D8) ──────────────────────────
// Only facts Brief holds: a total, date or count it does not know is left out,
// never shown as 0. The copy is specs/settings-brand-accounts' and DESIGN.md's.

export interface ImportStepView {
  label: string;
  state: 'done' | 'now' | 'next' | 'failed';
  detail?: string;
}
export interface ImportEntryView {
  steps: ImportStepView[];
  /** The import window's ruler, only for a walk verified to be date-ordered. */
  reach: { from: number; to: number; filled: { from: number; to: number }; label: string } | null;
  /** Small facts under the steps: liveness, why it is quiet, what search preparation means. */
  facts: string[];
}

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const day = (ms: number): string => DATE.format(new Date(ms));

/** The list a source commits before it reads records, where it has one (D5). */
const LISTING: Partial<Record<SourceKind, ListNoun>> = { 'google-calendar': 'calendars', slack: 'conversations' };

/** Who is slowing an import down, by name. */
function provider(source: SourceKind): string {
  switch (SOURCE_DESCRIPTORS[source].brand) {
    case 'google':
      return 'Google';
    case 'microsoft':
      return 'Microsoft';
    default:
      return appName(source);
  }
}

function slowReasonText(source: SourceKind, reason: SlowReason): string {
  switch (reason) {
    case 'provider-pacing':
      return `${provider(source)} is slowing Brief down; it keeps trying`;
    case 'provider-paused':
      return 'Slack paused Brief for a few minutes; it resumes by itself';
    case 'waiting-on-phone':
      return 'Waiting for your phone to send history';
    default:
      return assertNever(reason);
  }
}

/** Records the import holds so far: the run's count, or the durable count when that is higher. */
function heldCount(entry: AppEntry, p: ImportProgressView): number {
  return Math.max(p.read.count, entry.account?.count ?? entry.retained?.count ?? 0);
}

/** A failed import whose durable state needs the user (D2): it stopped, with what it committed kept. */
function stoppedForUser(entry: AppEntry, row: SourceSyncSnapshot): boolean {
  const state = entry.account?.state;
  return (
    state === 'reconnect-needed' ||
    state === 'permission-denied' ||
    state === 'scope-missing' ||
    row.status === 'reconnect-required' ||
    row.status === 'permission-required' ||
    row.errorCode !== null
  );
}

/**
 * The status line an app row shows while it imports, waits or has just caught up, or null for the row's usual line.
 * The row adds "checked {time}" as it always does.
 */
export function importStatus(
  entry: AppEntry,
  row: SourceSyncSnapshot | null,
): { kind: StatusMarkKind; text: string } | null {
  if (!row) return null;
  if (row.waitingBehind) return { kind: 'off', text: `Waiting · starts after ${appName(row.waitingBehind)}` };
  const p = row.progress;
  if (p) {
    const held = count(heldCount(entry, p), p.read.noun);
    if (p.failed && stoppedForUser(entry, row)) return { kind: 'err', text: `Import stopped · ${held} kept` };
    if (p.readingDone) return { kind: 'busy', text: `Preparing search · ${held}` };
    if (p.step === 'listing')
      return { kind: 'busy', text: `Importing · listing ${p.listed?.noun ?? LISTING[entry.source] ?? p.read.noun}` };
    return { kind: 'busy', text: `Importing · ${held} so far` };
  }
  // Caught up: the line folds to the oldest date held inside the import window, for a source that has one.
  const base = appStatus(entry);
  if (base.kind === 'on' && row.oldestInWindow !== undefined && SOURCE_DESCRIPTORS[entry.source].window)
    return { kind: 'on', text: `${base.text} · back to ${day(row.oldestInWindow)}` };
  return null;
}

/** How long nothing new has been committed, in words. */
function quietFor(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${minutes} min`;
}

/** The import entry under an app row, or null when no import lives (a routine check, or a restart before it reports). */
export function importEntryView(entry: AppEntry, row: SourceSyncSnapshot, now: number): ImportEntryView | null {
  const p = row.progress;
  if (!p) return null;
  const noun = p.read.noun;
  const held = heldCount(entry, p);
  const brand = SOURCE_DESCRIPTORS[entry.source].brand;
  const steps: ImportStepView[] = [
    {
      label: brand === 'google' || brand === 'microsoft' || brand === 'slack' ? 'Signed in' : 'Access granted',
      state: 'done',
    },
  ];
  const listNoun = p.listed?.noun ?? LISTING[entry.source];
  if (listNoun)
    steps.push({
      label: `Listing ${listNoun}`,
      state: p.step === 'listing' ? (p.failed ? 'failed' : 'now') : 'done',
      ...(p.listed ? { detail: count(p.listed.total, p.listed.noun) } : {}),
    });
  steps.push({
    label: `Reading ${noun}`,
    state: p.readingDone ? 'done' : p.step === 'listing' ? 'next' : p.failed ? 'failed' : 'now',
    ...(p.of && p.of.total > 0 && listNoun
      ? { detail: `${p.of.done.toLocaleString()} of ${count(p.of.total, listNoun)}` }
      : {}),
  });
  steps.push({
    label: 'Preparing search',
    state: p.readingDone ? 'now' : 'next',
    ...(p.readingDone && held > 0
      ? { detail: `${Math.max(0, held - row.projectionPending).toLocaleString()} of ${held.toLocaleString()} ready` }
      : {}),
  });

  let reach: ImportEntryView['reach'] = null;
  if (p.span && p.windowStartMs !== null && p.reach !== 'none') {
    const from = p.windowStartMs;
    reach =
      p.reach === 'newest-first'
        ? {
            from,
            to: now,
            filled: { from: Math.max(from, p.span.oldest), to: now },
            label: `back to ${day(p.span.oldest)}`,
          }
        : {
            from,
            to: now,
            filled: { from, to: Math.min(now, p.span.newest) },
            label: `up to ${day(Math.min(now, p.span.newest))}`,
          };
  }

  const facts: string[] = [];
  if (p.readingDone) facts.push('Items are already in Content and Inbox; search fills in as this finishes');
  else if (!p.failed) {
    if (p.quietForMs >= 60_000) facts.push(`No new ${noun} for ${quietFor(p.quietForMs)}`);
    else if (held > 0)
      facts.push(
        p.quietForMs < 1_000 ? 'Latest batch just now' : `Latest batch ${Math.floor(p.quietForMs / 1_000)} s ago`,
      );
    if (p.slowReason) facts.push(slowReasonText(entry.source, p.slowReason));
  }
  return { steps, reach, facts };
}

/** The Gmail entries that report sending (R21): a connected, importing or interrupted account. */
const SENDING_STATES: ReadonlySet<Account['state']> = new Set<Account['state']>([
  'connected',
  'importing',
  'interrupted',
]);
const SENDING_TEXT = { allowed: 'Sending allowed', 'not-enabled': 'Sending not enabled' } as const;

/**
 * Whether a Gmail entry's account may send (add-gmail-compose, specs/google-accounts): only a connected-family Gmail
 * entry whose row reports it; null shows nothing. It never changes the entry's state or its other actions.
 */
export function gmailSending(
  entry: AppEntry,
): { state: 'allowed' | 'not-enabled'; text: (typeof SENDING_TEXT)[keyof typeof SENDING_TEXT] } | null {
  const a = entry.account;
  if (entry.source !== 'gmail' || !a?.gmailSending || !SENDING_STATES.has(a.state)) return null;
  return { state: a.gmailSending, text: SENDING_TEXT[a.gmailSending] };
}

const STAR_SYNC_TEXT = { allowed: 'Star sync allowed', 'not-enabled': 'Star sync not allowed' } as const;

/**
 * Whether a Gmail entry's account syncs message stars to Gmail (complete-uat-ws03-chat-threads-stars D7): the same
 * connected-family Gmail entries as `gmailSending`; null shows nothing. It never changes the entry's state.
 */
export function gmailStarSync(
  entry: AppEntry,
): { state: 'allowed' | 'not-enabled'; text: (typeof STAR_SYNC_TEXT)[keyof typeof STAR_SYNC_TEXT] } | null {
  const a = entry.account;
  if (entry.source !== 'gmail' || !a?.gmailStarSync || !SENDING_STATES.has(a.state)) return null;
  return { state: a.gmailStarSync, text: STAR_SYNC_TEXT[a.gmailStarSync] };
}

/**
 * Whether an Outlook entry's account syncs message stars to Outlook's flag (complete-uat-ws03-chat-threads-stars D7):
 * the same connected family as Gmail's; null shows nothing. It never changes the entry's state.
 */
export function outlookStarSync(
  entry: AppEntry,
): { state: 'allowed' | 'not-enabled'; text: (typeof STAR_SYNC_TEXT)[keyof typeof STAR_SYNC_TEXT] } | null {
  const a = entry.account,
    starSync = a?.microsoft?.starSync;
  if (entry.source !== 'outlook-mail' || !a || !starSync || !SENDING_STATES.has(a.state)) return null;
  return { state: starSync, text: STAR_SYNC_TEXT[starSync] };
}

function accountKind(state: Account['state']): StatusMarkKind {
  switch (state) {
    case 'connected':
      return 'on';
    case 'importing':
    case 'interrupted':
    case 'cleanup-pending':
      return 'busy';
    case 'permission-denied':
    case 'admin-approval-needed':
      return 'need';
    case 'reconnect-needed':
    case 'link-lost':
    case 'unavailable':
    case 'replaced':
      return 'err';
    default:
      return 'off';
  }
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** Why an app needs a macOS permission, named in full (never "FDA"). */
function permissionNeed(source: SourceKind): string {
  switch (source) {
    case 'apple-mail':
    case 'apple-notes':
    case 'imessage':
      return 'Full Disk Access needed';
    case 'apple-calendar':
      return 'Calendar access needed';
    case 'apple-contacts':
      return 'Contacts access needed';
    case 'obsidian':
      return 'Vault access needed';
    case 'gmail':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
    case 'outlook-mail':
    case 'whatsapp':
    case 'slack':
      return 'Access needed';
    default:
      return assertNever(source);
  }
}

/**
 * The brand's one-line summary: its most urgent state, in the order failed,
 * needs a macOS permission, reconnect needed, needs admin approval, pending retention, importing,
 * then the account count; "Not connected" with no account.
 */
function summarise(
  id: BrandId,
  statuses: readonly ConnectorState[],
  entries: readonly AppEntry[],
  blocks: readonly AccountBlock[],
): BrandView['summary'] {
  const failed = entries.find((e) => e.state.status === 'error' && !e.account && !e.retained);
  if (failed) return { kind: 'err', text: `${failed.app} failed` };
  const need = entries.find(
    (e) => (!e.account && e.state.status === 'permission-denied') || e.account?.state === 'permission-denied',
  );
  if (need && id !== 'google') return { kind: 'need', text: permissionNeed(need.source) };
  const reconnect =
    entries.find(
      (e) => e.account && ['reconnect-needed', 'link-lost', 'replaced', 'unavailable'].includes(e.account.state),
    ) ?? (need && id === 'google' ? need : undefined);
  if (reconnect)
    return {
      kind: 'err',
      text: reconnectText(id),
    };
  const approval = entries.find((e) => e.account?.state === 'admin-approval-needed');
  if (approval) return { kind: 'need', text: 'Admin approval needed' };
  const pending = statuses.flatMap((s) => s.pendingRetention ?? []);
  if (pending.length)
    return {
      kind: 'busy',
      text: pending.some((op) => op.mode === 'delete') ? 'Deletion pending' : 'Disconnection pending',
    };
  if (
    entries.some(
      (e) =>
        e.account?.state === 'cleanup-pending' ||
        e.retained?.cleanup === 'pending' ||
        (!e.account && !e.retained && e.state.cleanup === 'pending'),
    )
  )
    return { kind: 'busy', text: 'Deletion pending' };
  const importing = entries.filter(
    (e) => e.account?.state === 'importing' || e.account?.state === 'interrupted',
  ).length;
  // The apps an import could be running in: connected, importing or interrupted.
  const apps = entries.filter((e) => e.account && SENDING_STATES.has(e.account.state)).length;
  if (id === 'apple') {
    const on = entries.filter((e) => !e.account && !e.retained && e.state.status === 'connected').length;
    return on ? { kind: 'on', text: `${plural(on, 'app', 'apps')} connected` } : { kind: 'off', text: 'Not connected' };
  }
  if (!blocks.length) return { kind: 'off', text: 'Not connected' };
  const noun = accountNouns(id);
  const total = plural(blocks.length, noun[0]!, noun[1]!);
  const paused = entries.filter((e) => e.account?.slack?.pausedUntil).length;
  if (paused) return { kind: 'busy', text: `${total} · ${paused} paused by Slack` };
  return importing
    ? { kind: 'busy', text: `${total} · importing ${importing} of ${plural(apps, 'app', 'apps')}` }
    : { kind: 'on', text: total };
}

function reconnectText(id: BrandId): string {
  switch (id) {
    case 'whatsapp':
      return 'Link again needed';
    case 'obsidian':
      return 'A vault needs attention';
    case 'slack':
      return 'Sign in again needed';
    case 'apple':
    case 'google':
    case 'microsoft':
      return 'Reconnect needed';
    default:
      return assertNever(id);
  }
}

function accountNouns(id: BrandId): readonly [string, string] {
  switch (id) {
    case 'whatsapp':
      return ['number', 'numbers'];
    case 'obsidian':
      return ['vault', 'vaults'];
    case 'slack':
      return ['workspace', 'workspaces'];
    case 'apple':
    case 'google':
    case 'microsoft':
      return ['account', 'accounts'];
    default:
      return assertNever(id);
  }
}

/**
 * A Google or WhatsApp account is a sign-in or a link, so its block's Small
 * line says whether that still holds, worst first. Brief stores no date an
 * account was added, so the line never claims one.
 */
export function signInLine(kind: string, accounts: ReadonlyArray<Pick<Account, 'state'>>, live: string): string {
  const has = (...states: Array<Account['state']>): boolean => accounts.some((a) => states.includes(a.state));
  const phrase = has('reconnect-needed')
    ? 'sign-in ended'
    : has('link-lost')
      ? 'link ended'
      : has('connected', 'importing', 'interrupted')
        ? live
        : has('paused')
          ? 'paused'
          : has('cleanup-pending')
            ? 'deleting imported data'
            : has('disconnected-retained')
              ? 'disconnected, imported data kept'
              : null;
  return phrase ? `${kind} · ${phrase}` : kind;
}

/** Every brand, in order, from the current status rows. */
function blockSummary(block: AccountBlock): BrandView['summary'] {
  if (block.pending.length) return { kind: 'busy', text: 'Removal pending' };
  const rank: Record<StatusMarkKind, number> = { err: 0, need: 1, busy: 2, on: 3, off: 4 };
  const states = block.apps
    .filter((app) => !app.synthetic && Boolean(app.account || app.retained))
    .map((app) => {
      const status = appStatus(app);
      if (app.account?.state === 'scope-missing')
        return { kind: 'need' as const, text: `${app.app} access not granted` };
      return status.kind === 'err' || status.kind === 'need'
        ? { ...status, text: `${app.app}: ${status.text}` }
        : status;
    });
  return states.sort((a, b) => rank[a.kind] - rank[b.kind])[0] ?? { kind: 'off', text: 'Not connected' };
}

export function brandViews(statuses: readonly ConnectorState[], platform: PlatformId = 'darwin'): BrandView[] {
  const byId = new Map(statuses.map((s) => [s.id, s]));
  return SOURCE_BRANDS.filter((brand) =>
    brand.apps.some((app) => platformCapabilities(platform).sources.includes(app.source)),
  ).map((brand) => {
    const rows = brand.apps
      .map((app) => byId.get(app.source))
      .filter((s): s is ConnectorState & { id: SourceKind } => s !== undefined && isDescriptorSource(s.id));
    const blocks: AccountBlock[] = [];
    const mac: AppEntry[] = [];
    switch (brand.id) {
      case 'google': {
        const keys: string[] = [];
        for (const row of rows)
          for (const account of row.accounts ?? []) if (!keys.includes(account.key)) keys.push(account.key);
        for (const key of keys) {
          const apps = rows.map((row) => {
            const actual = row.accounts?.find((a) => a.key === key);
            const account = actual ??
              // A source with no entry for a held account has not been granted for it.
              { id: '', key, label: key, count: 0, state: 'scope-missing' as const };
            return { source: row.id, app: appName(row.id), state: row, account, retained: null, synthetic: !actual };
          });
          const label = apps.find((app) => app.account?.label)?.account?.label ?? key;
          blocks.push({
            key: accountGroupKey('google', apps[0]!.source, key, apps[0]!.account!.id),
            title: label,
            detail: signInLine(
              'Google account',
              apps.map((app) => app.account!),
              'signed in',
            ),
            apps,
            members: apps.flatMap((app) =>
              app.account?.id ? [{ source: app.source, accountId: app.account.id }] : [],
            ),
            summary: { kind: 'off', text: 'Not connected' },
            pending: [],
          });
        }
        break;
      }
      case 'apple': {
        for (const row of rows)
          mac.push({ source: row.id, app: appName(row.id), state: row, account: null, retained: null });
        for (const row of rows) {
          const entries: AppEntry[] = [
            ...(row.accounts ?? []).map((account) => ({
              source: row.id,
              app: appName(row.id),
              state: row,
              account,
              retained: null,
            })),
            ...(row.retainedAccounts ?? []).map((retained) => ({
              source: row.id,
              app: appName(row.id),
              state: row,
              account: null,
              retained,
            })),
          ];
          for (const entry of entries) {
            const identity = entry.account ?? entry.retained!;
            const key = accountGroupKey('apple', row.id, identity.key ?? '', identity.id);
            let block = blocks.find((existing) => existing.key === key);
            if (!block) {
              block = {
                key,
                title: identity.label,
                detail: `${entry.app} account`,
                pending: [],
                apps: [],
                members: [],
                summary: { kind: 'off', text: 'Not connected' },
              };
              blocks.push(block);
            }
            block.apps.push(entry);
            if (identity.id) block.members.push({ source: row.id, accountId: identity.id });
          }
        }
        break;
      }
      case 'microsoft': {
        for (const row of rows)
          for (const account of row.accounts ?? []) {
            blocks.push({
              key: accountGroupKey('microsoft', row.id, account.key, account.id),
              title: account.label,
              detail: microsoftDetail(account),
              apps: [{ source: row.id, app: appName(row.id), state: row, account, retained: null }],
              members: account.id ? [{ source: row.id, accountId: account.id }] : [],
              summary: { kind: 'off', text: 'Not connected' },
              pending: [],
            });
          }
        break;
      }
      case 'whatsapp':
      case 'obsidian':
      case 'slack': {
        for (const row of rows)
          for (const account of row.accounts ?? []) {
            blocks.push({
              key: accountGroupKey(brand.id, row.id, account.key, account.id),
              title: account.label,
              detail: singleBrandDetail(row.id, account),
              apps: [{ source: row.id, app: appName(row.id), state: row, account, retained: null }],
              members: account.id ? [{ source: row.id, accountId: account.id }] : [],
              summary: { kind: 'off', text: 'Not connected' },
              pending: [],
            });
          }
        break;
      }
      default:
        assertNever(brand);
    }
    // Each pending operation has one home: the block holding one of its
    // accounts, else (Apple) its app's row for this Mac, else the brand page.
    const pending: PendingEntry[] = [];
    for (const row of rows)
      for (const op of row.pendingRetention ?? []) {
        const block = blocks.find((b) =>
          b.apps.some(
            (app) => app.source === row.id && op.accountIds.includes(app.account?.id || app.retained?.id || '\u0000'),
          ),
        );
        const macRow = mac.find((entry) => entry.source === row.id);
        if (block) block.pending.push({ source: row.id, op });
        else if (macRow) (macRow.pending ??= []).push({ source: row.id, op });
        else pending.push({ source: row.id, op });
      }
    for (const block of blocks) block.summary = blockSummary(block);
    const entries = [...mac, ...blocks.flatMap((b) => b.apps)];
    return {
      id: brand.id,
      label: brand.label,
      statuses: rows,
      mac,
      blocks,
      pending,
      summary: summarise(brand.id, rows, entries, blocks),
      ...(brand.id === 'apple'
        ? {
            deviceSummary: summarise(
              'apple',
              [],
              mac.filter((app) => !app.state.accounts?.length),
              [],
            ),
          }
        : {}),
    };
  });
}

/** A Microsoft account's Small line: personal, or work with its organization's domain, and whether its sign-in holds. */
function microsoftDetail(account: Account): string {
  const m = account.microsoft;
  const kind = m?.accountType === 'personal' ? 'Personal' : m?.tenantDomain ? `Work · ${m.tenantDomain}` : 'Work';
  return signInLine(kind, [account], 'signed in');
}

function singleBrandDetail(source: SourceKind, account: Account): string {
  switch (source) {
    case 'obsidian':
      return account.key.replace(/^obsidian:/, '');
    case 'slack':
      return signInLine(
        'Slack workspace',
        [account],
        account.slack?.pausedUntil ? 'signed in, paused by Slack' : 'signed in',
      );
    case 'whatsapp':
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'imessage':
    case 'apple-notes':
    case 'apple-calendar':
    case 'apple-contacts':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
      return signInLine('Linked device', [account], 'linked');
    default:
      return assertNever(source);
  }
}

/** The macOS permissions the Apple page lists, each with its state. */
export interface PermissionView {
  id: 'full_disk_access' | 'contacts' | 'calendars';
  label: string;
  uses: string;
  kind: StatusMarkKind;
  text: string;
  url: string;
}

const PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?';

export function applePermissions(
  prefs: Pick<Preferences, 'permissions'> | null,
  statuses: readonly ConnectorState[],
): PermissionView[] {
  const status = (id: string) => statuses.find((s) => s.id === id)?.status;
  const view = (
    id: PermissionView['id'],
    label: string,
    uses: string,
    pane: string,
    blocked: boolean,
    writeOnly = false,
  ): PermissionView => {
    const state = prefs?.permissions[id];
    const granted = state === 'granted' && !blocked;
    return {
      id,
      label,
      uses,
      url: `${PRIVACY}${pane}`,
      kind: granted ? 'on' : state === 'unprompted' && !blocked ? 'off' : 'need',
      text: granted
        ? 'Granted'
        : writeOnly && state === 'granted'
          ? 'Needs full calendar access'
          : state === 'unprompted' && !blocked
            ? 'Not asked yet'
            : 'Needed',
    };
  };
  return [
    view(
      'full_disk_access',
      'Full Disk Access',
      'Mail, Notes and Messages',
      'Privacy_AllFiles',
      ['apple-mail', 'apple-notes', 'imessage'].some((id) => status(id) === 'permission-denied'),
    ),
    view('contacts', 'Contacts', 'Contacts', 'Privacy_Contacts', status('apple-contacts') === 'permission-denied'),
    view(
      'calendars',
      'Calendars',
      'Calendar',
      'Privacy_Calendars',
      status('apple-calendar') === 'permission-denied',
      true,
    ),
  ];
}
