import { connectionSummary, syncDelayed } from './connectionSummary';
/**
 * Settings by brand, then account, then app (tighten-manuscript-design,
 * specs/settings-brand-accounts). A pure view model over the status Settings
 * already reads (`brief:listConnectorStatus`): it regroups, it adds no state.
 *
 * - Google: one block per Google account (`accounts[].key`, the address),
 *   with an app row each for Gmail, Calendar, Contacts and Drive.
 * - Apple: an "Apps" row per app (Mail, Notes, Calendar and Contacts share
 *   1 Apple Account; Messages reads this Mac), then one block per Apple
 *   Calendar account (`accounts[]`) and per Apple Mail or Notes account
 *   (`retainedAccounts[]`). Accounts from different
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
import { GOOGLE_ACCOUNT_STATE, GOOGLE_COUNT_NOUN } from './googleAccountStates.js';
import { MICROSOFT_ACCOUNT_STATE } from './microsoftAccountStates.js';
import { WHATSAPP_ACCOUNT_STATE } from '../components/whatsapp/WhatsappAccountRows.js';
import { OBSIDIAN_VAULT_STATE } from '../components/obsidian/ObsidianSettings.js';
import { SLACK_ACCOUNT_STATE } from '../components/slack/SlackAccountRows.js';
import { connectorCopy } from './connectorCopy.js';
import {
  BROWSER_ACCOUNT_STATE_LABELS,
  BROWSER_APPLE_SOURCES,
  BROWSER_CHECK_AGAIN_LABEL,
  isBrowserSource,
} from '../../../shared/web/browserSession.js';
import { relativeTime } from './relativeTime.js';
import { isAccountAuthenticationFailure, rowFailure } from '../../../shared/web/sourceFailureCodes.js';
import { failureReason, setAsideFragment } from '../../../shared/web/sourceFailureCopy.js';
import { isConfirmedLegacySourceAccount } from '../../../shared/web/legacySourceAccount.js';
import type { SetAsideKind } from '../../../shared/web/setAsideKinds.js';

export type Account = NonNullable<ConnectorState['accounts']>[number];
export type RetainedAccount = NonNullable<ConnectorState['retainedAccounts']>[number];
export type PendingOperation = NonNullable<ConnectorState['pendingRetention']>[number];

/** The app names used inside Settings, where 3 source rows use the canvas labels. */
function settingsAppName(source: SourceKind): string {
  if (source === 'apple-mail') return 'iCloud Mail';
  if (source === 'whatsapp') return 'Chats';
  if (source === 'slack') return 'Conversations';
  return appName(source);
}

/** Settings calls imported contact records cards; the source payload keeps its own noun. */
function settingsNoun(source: SourceKind, noun: string): string {
  return (source === 'google-contacts' || source === 'apple-contacts') && noun === 'contacts' ? 'cards' : noun;
}

export const BRIEF_SECTIONS = [
  { id: 'general', label: 'Preferences' },
  { id: 'search-and-assistant', label: 'Search and Assistant' },
  { id: 'automatic-downloads', label: 'Automatic downloads' },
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
  'reconnect-needed' | 'paused' | 'unavailable' | 'replaced' | BrowserNeedState
>;

/** The browser-session states that need the user (add-browser-session-sources D7). They read the same on every source. */
type BrowserNeedState = keyof typeof BROWSER_ACCOUNT_STATE_LABELS;
const isBrowserNeedState = (state: Account['state']): state is BrowserNeedState =>
  state in BROWSER_ACCOUNT_STATE_LABELS;
/** What each Apple Calendar account says about itself. */
export const CALENDAR_ACCOUNT_STATE: Record<CalendarAccountState, string> = {
  connected: 'Importing',
  importing: 'Importing now…',
  interrupted: 'Import unfinished; Brief continues on next launch',
  available: 'Not imported',
  'disconnected-retained': 'Disconnected; imported events kept',
  'cleanup-pending': 'Deleting imported events…',
  'permission-denied': 'Calendar access needed',
};

/** One source of one account (or, for an Apple app, of the app as a whole). */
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
  /** Apple's "Apps" rows: the app's pending operations that no account block holds. */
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
  /** Apple only: one row per app, for the app as a whole. */
  mac: AppEntry[];
  blocks: AccountBlock[];
  /** Pending operations no block holds. */
  pending: PendingEntry[];
  summary: { kind: StatusMarkKind; text: string };
  /** Apple source-level state without a known account's fault. */
  deviceSummary?: { kind: StatusMarkKind; text: string };
}

/** Keep uncertain accounts visible. A retired local source account needs its original key as positive evidence. */
function visibleStatus(status: ConnectorState): ConnectorState {
  if (!status.id.startsWith('apple-') || status.cleanup === 'pending' || status.pendingRetention?.length) return status;
  const keep = new Set<string>();
  for (const account of status.accounts ?? []) {
    if (account.count !== 0 || account.state !== 'disconnected-retained') keep.add(account.key);
  }
  for (const account of status.retainedAccounts ?? []) {
    if (account.key && (account.count !== 0 || account.enabled || account.cleanup === 'pending')) keep.add(account.key);
  }
  const visible = (key: string) => keep.has(key) || !isConfirmedLegacySourceAccount(status.id, key);
  return {
    ...status,
    ...(status.accounts ? { accounts: status.accounts.filter((account) => visible(account.key)) } : {}),
    ...(status.retainedAccounts
      ? {
          retainedAccounts: status.retainedAccounts.filter((account) => !account.key || visible(account.key)),
        }
      : {}),
  };
}

/** Hide raw identifiers when the source gives no useful account name. */
function accountTitle(source: SourceKind, label: string, key: string): string {
  const trimmed = label.trim();
  const technical =
    !trimmed ||
    /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(trimmed) ||
    trimmed.startsWith('[') ||
    (trimmed === key && !trimmed.includes('@') && !/^\+?[\d\s()-]{7,}$/.test(trimmed));
  if (!technical) return trimmed;
  switch (source) {
    case 'apple-mail':
      return 'Mail account on this Mac';
    case 'apple-notes':
      return 'Notes account on this Mac';
    case 'apple-calendar':
      return 'Calendar account on this Mac';
    case 'apple-contacts':
      return 'Contacts account on this Mac';
    case 'imessage':
      return 'Messages on this Mac';
    case 'gmail':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
      return 'Google account';
    case 'outlook-mail':
      return 'Outlook account';
    case 'teams':
      return 'Microsoft work account';
    case 'whatsapp':
      return 'WhatsApp number';
    case 'obsidian':
      return 'Obsidian vault';
    case 'slack':
      return 'Slack workspace';
    default:
      return assertNever(source);
  }
}

/** The count and the highest actionable state while a source's accounts are collapsed. */
export function accountGroupSummary(
  brand: Pick<BrandView, 'id' | 'blocks'>,
  syncStatuses: readonly SourceSyncSnapshot[] = [],
): string {
  const [one, many] = accountNouns(brand.id);
  const total = plural(brand.blocks.length, one, many);
  const states = brand.blocks.flatMap((block) => {
    const ownSync = syncStatuses.filter((row) =>
      block.members.some((member) => member.source === row.source && member.accountId === row.accountId),
    );
    const connection = ownSync.length ? accountConnection({ apps: block.apps, sync: ownSync }) : null;
    return [
      ...block.apps.filter((app) => !app.synthetic).map((app) => appStatus(app)),
      ...(connection?.state === 'sign-in-needed' ? [{ kind: 'need' as const, text: 'Sign-in needed' }] : []),
      ...(connection?.state === 'needs-update' ? [{ kind: 'err' as const, text: 'Brief needs an update' }] : []),
    ];
  });
  const urgent = states.find((status) => status.kind === 'err') ?? states.find((status) => status.kind === 'need');
  return urgent ? `${total} · ${urgent.text.replace(/ · .*/, '')}` : total;
}

/** The source index has one row per brand. Count held identities once and keep device access separate. */
export function brandIndexSummary(
  brand: BrandView,
  syncStatuses: readonly SourceSyncSnapshot[] = [],
): BrandView['summary'] {
  const blocks = brand.blocks.filter(
    (block) => brand.id !== 'apple' || block.apps.some((app) => app.source !== 'imessage'),
  );
  const [one, many] = accountNouns(brand.id);
  const total = blocks.length ? plural(blocks.length, one, many) : '';
  const kept = blocks.filter((block) =>
    block.apps
      .filter((app) => !app.synthetic)
      .every(
        (app) => app.account?.state === 'disconnected-retained' || (app.retained !== null && !app.retained.enabled),
      ),
  ).length;
  const withCount = (text: string): string => (total ? `${total} · ${text}` : text);
  const statuses = brand.statuses;
  const apps = [...brand.mac, ...brand.blocks.flatMap((block) => block.apps)].filter((app) => !app.synthetic);
  const syncFor = (app: AppEntry): SourceSyncSnapshot | null =>
    syncStatuses.find((row) => row.source === app.source && row.accountId === (app.account?.id ?? app.retained?.id)) ??
    null;
  const connections = brand.blocks.map((block) => {
    const sync = syncStatuses.filter((row) =>
      block.members.some((member) => member.source === row.source && member.accountId === row.accountId),
    );
    return accountConnection({ apps: block.apps, sync });
  });
  const snapshots = apps.map(syncFor).filter((row) => row !== null);
  if (snapshots.some((row) => row.connection)) {
    const summary = connectionSummary(snapshots, Date.now(), false);
    if (connections.some((c) => c.state === 'needs-update'))
      return { kind: 'err', text: withCount('Brief needs an update') };
    if (connections.some((c) => c.state === 'sign-in-needed'))
      return { kind: 'need', text: withCount('Sign-in needed') };
    if (summary.kind === 'need') return { kind: 'need', text: withCount('Needs attention') };
    if (summary.checking) return { kind: 'busy', text: withCount('Checking connection') };
    if (summary.confirmed < summary.total)
      return {
        kind: 'off',
        text: withCount(
          snapshots.some((s) => s.connection?.phase === 'offline') ? 'Offline' : 'Retrying automatically',
        ),
      };
    if (summary.delayed) return { kind: 'busy', text: withCount('Sync delayed') };
  }
  const importFailure = apps.map((app) => importStatus(app, syncFor(app))).find((status) => status?.kind === 'err');
  if (importFailure) return { kind: 'err', text: withCount('Import stopped') };
  if (connections.some((connection) => connection.state === 'needs-update'))
    return { kind: 'err', text: withCount('Brief needs an update') };
  const failed =
    statuses.some((row) => row.status === 'error') ||
    apps.some(
      (app) =>
        appStatus(app).kind === 'err' &&
        app.account?.state !== 'reconnect-needed' &&
        app.account?.state !== 'unavailable' &&
        app.account?.state !== 'replaced',
    );
  if (failed)
    return { kind: 'err', text: withCount(brand.summary.kind === 'err' ? brand.summary.text : 'Source failed') };
  const deniedRow = statuses.find((row) => row.status === 'permission-denied');
  const denied =
    apps.find((app) => app.account?.state === 'permission-denied')?.source ??
    (deniedRow && isDescriptorSource(deniedRow.id) ? deniedRow.id : undefined);
  if (denied) return { kind: 'need', text: withCount(permissionNeed(denied)) };
  if (apps.some((app) => app.account && ['reconnect-needed', 'replaced', 'unavailable'].includes(app.account.state)))
    return {
      kind: 'err',
      text: withCount(brand.summary.kind === 'err' ? brand.summary.text : reconnectText(brand.id)),
    };
  const signIns = connections.filter((connection) => connection.state === 'sign-in-needed').length;
  if (signIns) return { kind: 'need', text: withCount(`${signIns} ${signIns === 1 ? 'needs' : 'need'} sign-in`) };
  if (connections.some((connection) => connection.state === 'temporarily-unavailable'))
    return { kind: 'off', text: withCount('Temporarily unavailable') };
  if (connections.some((connection) => connection.state === 'checking'))
    return { kind: 'busy', text: withCount('Checking connection') };
  if (brand.summary.kind === 'busy' && /pending/i.test(brand.summary.text))
    return { kind: 'busy', text: withCount(brand.summary.text) };
  const paused = brand.blocks.filter((block) => block.apps.some((app) => app.account?.slack?.pausedUntil)).length;
  if (paused) return { kind: 'busy', text: withCount(`${paused} paused by Slack`) };
  const importing = brand.blocks.filter((block) => block.apps.some((app) => app.account?.state === 'importing')).length;
  if (importing) return { kind: 'busy', text: withCount(`${importing} importing`) };
  if (kept) {
    const connected = blocks.length - kept;
    const active = connected ? `${connected} ${brand.id === 'whatsapp' ? 'linked' : 'connected'} · ` : '';
    return { kind: connected ? 'on' : 'off', text: `${active}${kept} kept` };
  }
  if (total) return { kind: 'on', text: total };
  return brand.summary;
}

/**
 * The failure code of a sync row that stops its import (make-source-imports-resilient D10): the shared rule `rowFailure`.
 * The status read gives only a current failure, and a run that failed with an item code is stuck too (review M6).
 */
function currentFailure(entry: AppEntry, row: SourceSyncSnapshot | null | undefined): string | null {
  if (
    (entry.account?.verification || entry.retained?.verification) &&
    row?.status === 'reconnect-required' &&
    isAccountAuthenticationFailure(row.errorCode)
  )
    return null;
  if (row && syncDelayed(row)) return null;
  return rowFailure(row?.errorCode);
}

/** The words of a stopped import, with the failure's plain reason when it has one. */
function stoppedText(code: string | null): string {
  const reason = code === null ? null : failureReason(code);
  return reason ? `Import stopped: ${reason}` : 'Import stopped';
}

/**
 * The mark and words one app row shows. With the app's sync row, an unfinished import with no current `account` or
 * `source` failure reads as connected (D10). The set-aside parts are not said here: the app row says them in its own
 * sentence (`appRowText`, clarify-source-connection-settings D7).
 */
export function appStatus(entry: AppEntry, row?: SourceSyncSnapshot | null): { kind: StatusMarkKind; text: string } {
  if (entry.retained) {
    const r = entry.retained;
    if (r.cleanup === 'pending') return { kind: 'busy', text: 'Deleting imported data…' };
    if (r.enabled && entry.state.status === 'permission-denied')
      return { kind: 'need', text: permissionNeed(entry.source) };
    if (r.enabled && entry.state.status === 'error') return { kind: 'err', text: entry.state.error ?? 'Unavailable' };
    return {
      kind: r.enabled ? 'on' : 'off',
      text: `${r.enabled ? 'Connected' : 'Disconnected; imported data kept'} · ${count(r.count, settingsNoun(entry.source, SOURCE_DESCRIPTORS[entry.source].recordNoun))}`,
    };
  }
  if (entry.account) {
    const a =
      entry.account.state === 'interrupted' && row && currentFailure(entry, row) === null
        ? { ...entry.account, state: 'connected' as const }
        : entry.account;
    if (isBrowserNeedState(a.state)) {
      const words = BROWSER_ACCOUNT_STATE_LABELS[a.state];
      return { kind: accountKind(a.state), text: a.count > 0 ? `${words} · ${count(a.count, 'imported')}` : words };
    }
    let words: string;
    let noun: string;
    switch (entry.source) {
      case 'gmail':
      case 'google-calendar':
      case 'google-contacts':
      case 'google-drive':
        words = GOOGLE_ACCOUNT_STATE[a.state] ?? a.state;
        noun = GOOGLE_COUNT_NOUN[entry.source];
        break;
      case 'outlook-mail':
      case 'teams':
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
        noun = 'cards';
        break;
      case 'imessage':
        words =
          a.state === 'connected' ? 'Connected' : (CALENDAR_ACCOUNT_STATE[a.state as CalendarAccountState] ?? a.state);
        noun = 'messages';
        break;
      default:
        return assertNever(entry.source);
    }
    return {
      kind: accountKind(a.state),
      text: a.count > 0 ? `${words} · ${count(a.count, settingsNoun(entry.source, noun))}` : words,
    };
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
      return 'Checking older WhatsApp messages';
    default:
      return assertNever(reason);
  }
}

/** Records the import holds so far: the run's count, or the durable count when that is higher. */
function heldCount(entry: AppEntry, p: ImportProgressView): number {
  return Math.max(p.read.count, entry.account?.count ?? entry.retained?.count ?? 0);
}

/**
 * A failed import whose durable state needs the user (D2): it stopped, with what it committed kept. Only an `account`
 * or `source` failure that is still current counts (make-source-imports-resilient D10); set-aside parts do not.
 */
function stoppedForUser(entry: AppEntry, row: SourceSyncSnapshot): boolean {
  const state = entry.account?.state;
  return (
    state === 'reconnect-needed' ||
    state === 'permission-denied' ||
    (row.status === 'reconnect-required' && !entry.account?.verification && !entry.retained?.verification) ||
    row.status === 'permission-required' ||
    currentFailure(entry, row) !== null
  );
}

/** An account whose own state says nothing of a failure: its sync row's current failure tells. */
const STATES_WITHOUT_FAILURE: ReadonlyArray<Account['state']> = ['connected', 'importing', 'interrupted'];

/**
 * The status line an app row shows while it imports, waits or has just caught up, or null for the row's usual line.
 * The row adds "checked {time}" as it always does.
 */
export function importStatus(
  entry: AppEntry,
  row: SourceSyncSnapshot | null,
): { kind: StatusMarkKind; text: string } | null {
  if (!row) return null;
  if (entry.account && ['sign-in-needed', 'sign-in-again', 'reconnect-needed'].includes(entry.account.state))
    return null;
  if (syncDelayed(row)) return { kind: 'busy', text: 'Sync delayed' };
  if (row.waitingBehind) return { kind: 'off', text: `Waiting · starts after ${appName(row.waitingBehind)}` };
  const p = row.progress;
  if (p) {
    const held = count(heldCount(entry, p), settingsNoun(entry.source, p.read.noun));
    if (p.failed && stoppedForUser(entry, row))
      return { kind: 'err', text: `${stoppedText(currentFailure(entry, row))} · ${held} kept` };
    if (p.readingDone) return { kind: 'busy', text: `Preparing search · ${held}` };
    if (p.step === 'listing')
      return {
        kind: 'busy',
        text: `Importing · listing ${settingsNoun(entry.source, p.listed?.noun ?? LISTING[entry.source] ?? p.read.noun)}`,
      };
    // How far back the import has reached so far: the oldest held date inside the window, for a source that has one.
    const back =
      row.oldestInWindow !== undefined && SOURCE_DESCRIPTORS[entry.source].window
        ? ` · back to ${day(row.oldestInWindow)}`
        : '';
    return { kind: 'busy', text: `Importing · ${held} so far${back}` };
  }
  // A current failure of the account or the source stops the import (D10), also with no import entry (a restart).
  const failure = currentFailure(entry, row);
  // A Mac store's row (iMessage) has no account state: an enabled store that is not waiting for a permission tells.
  const quiet = entry.account
    ? STATES_WITHOUT_FAILURE.includes(entry.account.state)
    : !!entry.retained?.enabled && entry.retained.cleanup !== 'pending' && entry.state.status === 'connected';
  if (failure !== null && quiet) return { kind: 'err', text: stoppedText(failure) };
  // Caught up: the line folds to the oldest date held inside the import window, for a source that has one.
  const base = appStatus(entry, row);
  if (base.kind === 'on' && row.oldestInWindow !== undefined && SOURCE_DESCRIPTORS[entry.source].window)
    return { kind: 'on', text: `${base.text} · back to ${day(row.oldestInWindow)}` };
  // An unfinished import with no current failure reads as connected; appStatus without the row cannot tell.
  return entry.account?.state === 'interrupted' ? base : null;
}

/** How long nothing new has been committed, in words. */
function quietFor(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${minutes} min`;
}

/** The import entry under an app row, or null when no import lives (a routine check, or a restart before it reports). */
export function importEntryView(entry: AppEntry, row: SourceSyncSnapshot, now: number): ImportEntryView | null {
  if (entry.account && ['sign-in-needed', 'sign-in-again', 'reconnect-needed'].includes(entry.account.state))
    return null;
  const p = row.progress;
  if (!p) return null;
  const noun = settingsNoun(entry.source, p.read.noun);
  const held = heldCount(entry, p);
  const brand = SOURCE_DESCRIPTORS[entry.source].brand;
  const steps: ImportStepView[] = [
    {
      label: brand === 'google' || brand === 'microsoft' || brand === 'slack' ? 'Signed in' : 'Access granted',
      state: 'done',
    },
  ];
  const listNoun = p.listed?.noun ? settingsNoun(entry.source, p.listed.noun) : LISTING[entry.source];
  const progressTotalNoun = listNoun ?? (entry.source === 'obsidian' ? noun : null);
  if (listNoun)
    steps.push({
      label: `Listing ${listNoun}`,
      state: p.step === 'listing' ? (p.failed ? 'failed' : 'now') : 'done',
      ...(p.listed ? { detail: count(p.listed.total, settingsNoun(entry.source, p.listed.noun)) } : {}),
    });
  steps.push({
    label: `Reading ${noun}`,
    state: p.readingDone ? 'done' : p.step === 'listing' ? 'next' : p.failed ? 'failed' : 'now',
    ...(p.of && p.of.total > 0 && progressTotalNoun
      ? { detail: `${p.of.done.toLocaleString()} of ${count(p.of.total, progressTotalNoun)}` }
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

// ─── Account block (clarify-source-connection-settings D4, D5) ───────────────
// The connection status line and the app rows are 2 separate lines: the status line says only whether the account is
// connected, and each app row says only its import state and what Brief holds.

/** The labelled actions of an account block (D3). */
export const ACCOUNT_BLOCK_ACTION_LABELS = { content: 'View imported data', disconnect: 'Disconnect…' } as const;

/**
 * The accessible names of the account block's actions: the visible words and the account's name, so a screen reader
 * tells the actions of 2 accounts apart.
 */
export const ACCOUNT_BLOCK_ACTION_NAMES = {
  content: (account: string): string => `View imported data of ${account}`,
  disconnect: (account: string): string => `Disconnect ${account}…`,
  status: (label: string, account: string): string => `${label} for ${account}`,
} as const;

/**
 * The connection states of an account (D4). `signed-in`: the browser session is signed in, and Brief imported nothing
 * of the account yet. `deleting`: Brief deletes the account's imported data. `paused`: the user paused the import, and
 * the session is kept. `unavailable`: the account cannot import now (a missing or replaced vault, a missing macOS
 * permission); its `reason` holds the words that its app row uses.
 */
export type AccountConnectionState =
  | 'connected'
  | 'checking'
  | 'temporarily-unavailable'
  | 'sign-in-needed'
  | 'needs-update'
  | 'signed-in'
  | 'kept'
  | 'deleting'
  | 'paused'
  | 'unavailable';
/** The 1 action of the connection status line. */
export type AccountConnectionAction = 'sign-in-again' | 'check-again' | 'connect';

export interface AccountConnection {
  state: AccountConnectionState;
  /** The newest completed check of the account's apps, or null before the first check. */
  checkedAt: number | null;
  action: AccountConnectionAction | null;
  /** For `unavailable`: the mark and the words of the app row's state. */
  reason?: { kind: StatusMarkKind; text: string } | undefined;
}

/** What `accountConnection` reads: the apps of 1 account block and the sync rows of those apps. */
export interface AccountConnectionRow {
  apps: readonly AppEntry[];
  sync: readonly SourceSyncSnapshot[];
}

type AppConnection = 'sign-in' | 'update' | 'on' | 'deleting' | 'paused' | 'unavailable' | 'off';

/** How 1 app entry counts for the connection of its account. */
function connectionOf(entry: AppEntry): AppConnection {
  if (entry.retained) return entry.retained.cleanup === 'pending' ? 'deleting' : entry.retained.enabled ? 'on' : 'off';
  if (!entry.account) {
    // A source without account rows (iMessage on this Mac): its connector status.
    const status = entry.state.status;
    if (entry.state.cleanup === 'pending') return 'deleting';
    return status === 'connected' || status === 'permission-denied' || status === 'error' ? 'on' : 'off';
  }
  switch (entry.account.state) {
    case 'sign-in-needed':
    case 'sign-in-again':
    case 'reconnect-needed':
      return 'sign-in';
    case 'needs-update':
      return 'update';
    case 'connected':
    case 'importing':
    case 'interrupted':
      return 'on';
    case 'paused':
      return 'paused';
    case 'permission-denied':
    case 'unavailable':
    case 'replaced':
      return 'unavailable';
    case 'cleanup-pending':
      return 'deleting';
    case 'available':
    case 'disconnected-retained':
      return 'off';
    default:
      return assertNever(entry.account.state);
  }
}

/** The mark and the words of an app row's own state, with no count: the reason of an `unavailable` account. */
function unavailableReason(entry: AppEntry): { kind: StatusMarkKind; text: string } {
  return appStatus(entry.account ? { ...entry, account: { ...entry.account, count: 0 } } : entry);
}

/**
 * The connection of 1 account (D4), from the browser account state and the sync status only. A part that failed stays
 * on its app row and does not change this. A source that does not use the browser (iMessage, Obsidian) is connected
 * or kept.
 */
export function accountConnection(row: AccountConnectionRow): AccountConnection {
  const apps = row.apps.filter((app) => !app.synthetic);
  const browser = apps.some((app) => isBrowserSource(app.source));
  const states = apps.map(connectionOf);
  const checks = [...row.sync.map((s) => s.lastSuccessAt), ...apps.map((app) => app.account?.lastCheck ?? null)].filter(
    (at): at is number => at !== null,
  );
  const checkedAt = checks.length ? Math.max(...checks) : null;
  // An account with no app on: Brief deletes its data, the user paused it, or it cannot import now.
  const notOn = (): AccountConnection | null => {
    if (states.includes('deleting')) return { state: 'deleting', checkedAt, action: null };
    if (states.includes('paused')) return { state: 'paused', checkedAt, action: browser ? 'connect' : null };
    const blocked = apps.find((app) => connectionOf(app) === 'unavailable');
    return blocked ? { state: 'unavailable', checkedAt, action: null, reason: unavailableReason(blocked) } : null;
  };
  if (browser) {
    if (states.includes('sign-in')) return { state: 'sign-in-needed', checkedAt, action: 'sign-in-again' };
    if (states.includes('update')) return { state: 'needs-update', checkedAt, action: 'check-again' };
    const evidence = row.sync.find((s) => s.connection)?.connection;
    if (evidence?.phase === 'sign-in-needed') return { state: 'sign-in-needed', checkedAt, action: 'sign-in-again' };
    if (evidence?.phase === 'needs-update') return { state: 'needs-update', checkedAt, action: 'check-again' };
    if (evidence?.phase === 'checking') return { state: 'checking', checkedAt, action: null };
    if (evidence && ['waiting', 'offline', 'unavailable'].includes(evidence.phase))
      return { state: 'temporarily-unavailable', checkedAt, action: null };
    if (evidence?.phase === 'verified') return { state: 'connected', checkedAt: evidence.verifiedAt, action: null };
    const verification = apps.map((app) => app.account?.verification ?? app.retained?.verification).find(Boolean);
    if (verification === 'checking') return { state: 'checking', checkedAt, action: null };
    if (verification === 'unavailable') return { state: 'temporarily-unavailable', checkedAt, action: null };
    if (!verification && row.sync.some((s) => s.status === 'reconnect-required'))
      return { state: 'sign-in-needed', checkedAt, action: 'sign-in-again' };
    if (states.includes('on')) return { state: 'connected', checkedAt, action: null };
    const other = notOn();
    if (other) return other;
    // Signed in and never imported: no app holds kept data.
    if (
      apps.some((app) => app.account?.state === 'available') &&
      !apps.some((app) => app.retained || app.account?.state === 'disconnected-retained')
    )
      return { state: 'signed-in', checkedAt, action: 'connect' };
    return { state: 'kept', checkedAt, action: 'connect' };
  }
  // iMessage and Obsidian keep their own connect steps, so a kept account offers no action here.
  if (states.includes('on')) return { state: 'connected', checkedAt, action: null };
  return notOn() ?? { state: 'kept', checkedAt, action: null };
}

/** "checked 2 min ago"; `word` starts the phrase ("Checked" at a sentence start). */
function checkedPhrase(at: number, now: number, word = 'checked'): string {
  const ago = relativeTime(at, now, 'named');
  return ago === 'just now' ? `${word} just now` : `${word} ${ago} ago`;
}

/** The words of the connection status line and of its action. WhatsApp says "linked" where the others say "connected". */
export function accountConnectionLine(
  connection: AccountConnection,
  source: SourceKind,
  now: number,
): { kind: StatusMarkKind; text: string; actionLabel: string | null } {
  const whatsapp = source === 'whatsapp';
  const actionLabel = (() => {
    switch (connection.action) {
      case null:
        return null;
      case 'sign-in-again':
        return whatsapp ? 'Link again' : 'Sign in again';
      case 'check-again':
        return BROWSER_CHECK_AGAIN_LABEL;
      case 'connect':
        return whatsapp ? 'Link again' : 'Connect';
      default:
        return assertNever(connection.action);
    }
  })();
  switch (connection.state) {
    case 'checking':
      return { kind: 'busy', text: 'Checking connection.', actionLabel };
    case 'temporarily-unavailable':
      return { kind: 'off', text: 'Temporarily unavailable.', actionLabel };
    case 'connected': {
      const word = whatsapp ? 'Linked' : 'Connected';
      const checked = connection.checkedAt === null ? '' : ` ${checkedPhrase(connection.checkedAt, now, 'Checked')}.`;
      return { kind: 'on', text: `${word}.${checked}`, actionLabel };
    }
    case 'sign-in-needed':
      return { kind: 'need', text: `${BROWSER_ACCOUNT_STATE_LABELS['sign-in-needed']}.`, actionLabel };
    case 'needs-update':
      return { kind: 'err', text: `Stopped. ${BROWSER_ACCOUNT_STATE_LABELS['needs-update']}.`, actionLabel };
    case 'signed-in':
      return { kind: 'off', text: `${whatsapp ? 'Linked' : 'Signed in'}. Nothing imported yet.`, actionLabel };
    case 'kept':
      return { kind: 'off', text: 'Disconnected. Imported data kept.', actionLabel };
    case 'deleting':
      return { kind: 'busy', text: 'Deleting imported data.', actionLabel };
    case 'paused':
      return { kind: 'off', text: 'Paused.', actionLabel };
    case 'unavailable':
      return {
        kind: connection.reason?.kind ?? 'err',
        text: `${connection.reason?.text ?? 'Not available'}.`,
        actionLabel,
      };
    default:
      return assertNever(connection.state);
  }
}

/** The facts 1 app row of an account block reads (D5). */
export interface AppRowFacts {
  source: SourceKind;
  /** The records Brief holds, or null when the status facts have not given the count yet. */
  count: number | null;
  /** The app's sync row: the last check, the reach inside the import window and the running import. */
  sync: SourceSyncSnapshot | null;
  /** The parts that the account's runs set aside, by kind (make-source-imports-resilient D10). */
  setAside?: Partial<Record<SetAsideKind, number>> | undefined;
  /** A lost sign-in stops acquisition even if the last sync snapshot still has progress. */
  blocked?: boolean;
  /** The current account run is importing, even before its next progress snapshot arrives. */
  running?: boolean;
}

/**
 * What 1 app row says it holds (D5): the count in the app's own noun, then the reach where the source has an import
 * window and the last check. A count that is not known yet reads "Counting…", never 0. While an import runs, the label
 * is "Importing" and the detail holds the count so far. With set-aside parts the label is 1 sentence (D7): "5,424
 * messages imported. 2 conversations set aside."
 */
export function appRowText(facts: AppRowFacts, now: number): { label: string; detail: string } {
  const descriptor = SOURCE_DESCRIPTORS[facts.source];
  const noun = settingsNoun(facts.source, descriptor.recordNoun);
  const sync = facts.sync;
  const reach = descriptor.window && sync?.oldestInWindow !== undefined ? `Back to ${day(sync.oldestInWindow)}` : null;
  const reachMidSentence = reach ? `back${reach.slice(4)}` : null;
  const p = facts.blocked ? null : sync?.progress;
  if (p) {
    const soFar = Math.max(p.read.count, facts.count ?? 0);
    const batch =
      p.quietForMs >= 60_000
        ? `no new ${noun} for ${quietFor(p.quietForMs)}`
        : p.quietForMs < 1_000
          ? 'last batch just now'
          : `last batch ${Math.floor(p.quietForMs / 1_000)} s ago`;
    const lastCompleted =
      sync?.lastSuccessAt != null ? checkedPhrase(sync.lastSuccessAt, now, 'last completed check') : null;
    return {
      label: 'Importing',
      detail: [`${count(soFar, noun)} so far`, reachMidSentence, batch, lastCompleted].filter(Boolean).join(' · '),
    };
  }
  if (facts.running && !facts.blocked) {
    const lastCompleted =
      sync?.lastSuccessAt != null ? checkedPhrase(sync.lastSuccessAt, now, 'last completed check') : null;
    return {
      label: 'Importing',
      detail: [
        facts.count === null ? 'Counting…' : `${count(facts.count, noun)} so far`,
        reachMidSentence,
        lastCompleted,
      ]
        .filter(Boolean)
        .join(' · '),
    };
  }
  const checked = sync?.lastSuccessAt != null ? checkedPhrase(sync.lastSuccessAt, now) : null;
  const setAside = facts.setAside ? setAsideFragment(facts.setAside, facts.source) : '';
  if (setAside)
    return {
      label: facts.count === null ? `${setAside}.` : `${count(facts.count, noun)} imported. ${setAside}.`,
      detail: [reach, checked].filter(Boolean).join(' · '),
    };
  return {
    label: facts.count === null ? 'Counting…' : count(facts.count, noun),
    detail: [reach, checked].filter(Boolean).join(' · '),
  };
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
    case 'sign-in-needed':
    case 'sign-in-again':
      return 'need';
    case 'needs-update':
      return 'err';
    case 'reconnect-needed':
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
    case 'imessage':
      return 'Full Disk Access needed';
    case 'obsidian':
      return 'Vault access needed';
    case 'apple-mail':
    case 'apple-notes':
    case 'apple-calendar':
    case 'apple-contacts':
    case 'gmail':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
    case 'outlook-mail':
    case 'teams':
    case 'whatsapp':
    case 'slack':
      return 'Access needed';
    default:
      return assertNever(source);
  }
}

/**
 * The brand's one-line summary: its most urgent state, in the order failed,
 * needs a macOS permission, reconnect needed, pending retention, importing,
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
    entries.find((e) => e.account && ['reconnect-needed', 'replaced', 'unavailable'].includes(e.account.state)) ??
    (need && id === 'google' ? need : undefined);
  if (reconnect)
    return {
      kind: 'err',
      text: reconnectText(id),
    };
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
  const apps = entries.filter(
    (e) => e.account && ['connected', 'importing', 'interrupted'].includes(e.account.state),
  ).length;
  if (id === 'apple') {
    const on = new Set(
      entries
        .filter(
          (e) =>
            !e.synthetic &&
            ((e.account && ['connected', 'importing', 'interrupted'].includes(e.account.state)) ||
              e.retained?.enabled ||
              (!e.account && !e.retained && !isBrowserSource(e.source) && e.state.status === 'connected')),
        )
        .map((e) => e.source),
    ).size;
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
 * The Small line of an account block: what the account is (for example "Work · contoso.com"), and only what the
 * connection status line does not say. The status line says whether the account is connected, needs a sign-in, is
 * paused, is being deleted or is disconnected (clarify-source-connection-settings D4), so this line does not repeat it.
 * `live`: a note for an account whose session holds (Slack's pause). Brief stores no date an account was added, so the
 * line never claims one.
 */
export function accountDetailLine(
  kind: string,
  accounts: ReadonlyArray<Pick<Account, 'state'>>,
  live: string | null = null,
): string {
  const has = (...states: Array<Account['state']>): boolean => accounts.some((a) => states.includes(a.state));
  const phrase =
    !has('reconnect-needed', 'sign-in-needed', 'sign-in-again') && has('connected', 'importing', 'interrupted')
      ? live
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
      return status.kind === 'err' || status.kind === 'need'
        ? { ...status, text: `${app.app}: ${status.text}` }
        : status;
    });
  return states.sort((a, b) => rank[a.kind] - rank[b.kind])[0] ?? { kind: 'off', text: 'Not connected' };
}

export function brandViews(statuses: readonly ConnectorState[], platform: PlatformId = 'darwin'): BrandView[] {
  const byId = new Map(statuses.map((s) => visibleStatus(s)).map((s) => [s.id, s]));
  return SOURCE_BRANDS.filter((brand) =>
    brand.apps.some((app) => platformCapabilities(platform).sources.includes(app.source)),
  )
    .sort(
      (a, b) =>
        ['apple', 'google', 'microsoft', 'whatsapp', 'slack', 'obsidian'].indexOf(a.id) -
        ['apple', 'google', 'microsoft', 'whatsapp', 'slack', 'obsidian'].indexOf(b.id),
    )
    .map((brand) => {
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
                // A source with no entry for a held account is not imported for it: Connect turns it on.
                { id: '', key, label: key, count: 0, state: 'available' as const };
              return {
                source: row.id,
                app: settingsAppName(row.id),
                state: row,
                account,
                retained: null,
                synthetic: !actual,
              };
            });
            const label = accountTitle(
              apps[0]!.source,
              apps.find((app) => app.account?.label)?.account?.label ?? key,
              key,
            );
            blocks.push({
              key: accountGroupKey('google', apps[0]!.source, key, apps[0]!.account!.id),
              title: label,
              detail: accountDetailLine(
                'Google account',
                apps.map((app) => app.account!),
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
            mac.push({ source: row.id, app: settingsAppName(row.id), state: row, account: null, retained: null });
          for (const row of rows) {
            const entries: AppEntry[] = [
              ...(row.accounts ?? []).map((account) => ({
                source: row.id,
                app: settingsAppName(row.id),
                state: row,
                account,
                retained: null,
              })),
              ...(row.retainedAccounts ?? []).map((retained) => ({
                source: row.id,
                app: settingsAppName(row.id),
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
                  title: accountTitle(row.id, identity.label, identity.key ?? identity.id),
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
          // The Apple Account's block lists every iCloud app, as a Google account does: an iCloud app with no account
          // (its data was deleted) gets a not-imported row, whose Connect turns it on again.
          const account = blocks.find((block) =>
            block.apps.some(
              (app) =>
                isBrowserSource(app.source) &&
                app.account &&
                !['available', 'disconnected-retained', 'cleanup-pending'].includes(app.account.state),
            ),
          );
          const identity = account?.apps.find((app) => app.account)?.account;
          if (account && identity) {
            for (const row of rows)
              if (isBrowserSource(row.id) && !row.accounts?.length && !row.retainedAccounts?.length)
                account.apps.push({
                  source: row.id,
                  app: settingsAppName(row.id),
                  state: row,
                  account: { id: '', key: identity.key, label: identity.label, count: 0, state: 'available' },
                  retained: null,
                  synthetic: true,
                });
            // The account page reads Mail, Calendar, Contacts, then Notes.
            const order: string[] = [
              'apple-mail',
              'apple-calendar',
              'apple-contacts',
              'apple-notes',
              ...BROWSER_APPLE_SOURCES,
              ...rows.map((row) => row.id),
            ];
            account.apps.sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
          }
          break;
        }
        case 'microsoft': {
          for (const row of rows)
            for (const account of row.accounts ?? []) {
              blocks.push({
                key: accountGroupKey('microsoft', row.id, account.key, account.id),
                title: accountTitle(row.id, account.label, account.key),
                detail: microsoftDetail(account),
                apps: [{ source: row.id, app: settingsAppName(row.id), state: row, account, retained: null }],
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
                title: accountTitle(row.id, account.label, account.key),
                detail: singleBrandDetail(row.id, account),
                apps: [{ source: row.id, app: settingsAppName(row.id), state: row, account, retained: null }],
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
      // accounts, else (Apple) the row of Messages in This Mac, else the brand page.
      const pending: PendingEntry[] = [];
      for (const row of rows)
        for (const op of row.pendingRetention ?? []) {
          const block = blocks.find((b) =>
            b.apps.some(
              (app) => app.source === row.id && op.accountIds.includes(app.account?.id || app.retained?.id || '\u0000'),
            ),
          );
          // An iCloud app has no row in This Mac: its operation goes to the brand page.
          const macRow = mac.find((entry) => entry.source === row.id && !isBrowserSource(row.id));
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

/** A Microsoft account's Small line: personal, or work with its organization's domain. */
function microsoftDetail(account: Account): string {
  const m = account.microsoft;
  const kind = m?.accountType === 'personal' ? 'Personal' : m?.tenantDomain ? `Work · ${m.tenantDomain}` : 'Work';
  return accountDetailLine(kind, [account]);
}

function singleBrandDetail(source: SourceKind, account: Account): string {
  switch (source) {
    case 'obsidian':
      return account.key.replace(/^obsidian:/, '');
    case 'slack':
      return accountDetailLine('Slack workspace', [account], account.slack?.pausedUntil ? 'paused by Slack' : null);
    case 'whatsapp':
    case 'gmail':
    case 'outlook-mail':
    case 'teams':
    case 'apple-mail':
    case 'imessage':
    case 'apple-notes':
    case 'apple-calendar':
    case 'apple-contacts':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
      return accountDetailLine('Linked device', [account]);
    default:
      return assertNever(source);
  }
}

/** The macOS permissions the Apple page lists, each with its state. Only iMessage needs one (Full Disk Access). */
export interface PermissionView {
  id: 'full_disk_access';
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
  ): PermissionView => {
    const state = prefs?.permissions[id];
    const granted = state === 'granted' && !blocked;
    return {
      id,
      label,
      uses,
      url: `${PRIVACY}${pane}`,
      kind: granted ? 'on' : state === 'unprompted' && !blocked ? 'off' : 'need',
      text: granted ? 'Granted' : state === 'unprompted' && !blocked ? 'Not asked yet' : 'Needed',
    };
  };
  return [
    view(
      'full_disk_access',
      'Full Disk Access',
      'Messages',
      'Privacy_AllFiles',
      status('imessage') === 'permission-denied',
    ),
  ];
}
