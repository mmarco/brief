/**
 * A brand's Settings page (specs/settings-brand-accounts): the brand's header
 * and add action, at most one brand block, then its accounts, each listing
 * the apps Brief reads from it. Every action runs the same handler the single
 * Settings page ran (lib/useSettingsActions.ts); nothing starts without a
 * click.
 */
import './brand-account.css';
import { chooseAccountGroupKind, chooseObsidianVaultKind, useAccountModeView } from '../../lib/accountMode';
import { brief } from '../../lib/brief.js';
import type { ReactNode } from 'react';
import { StatusMark, type StatusMarkKind } from '../StatusMark.js';
import { AccountBlock, type AccountAppRowView, type AccountBlockProps } from './AccountBlock.js';
import { ConnectBlock, connectBlockChoosing, type ConnectImportWindow } from './ConnectBlock.js';
import { useBrowserSignInProgress } from '../../lib/useBrowserSignInProgress.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { Segmented } from '../ui/segmented.js';
import { Button, InlineAction } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';
import { SourceFreshness, freshnessParts } from '../SourceFreshness.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu.js';
import { Icon } from '../ui/Icon.js';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus.js';
import {
  accountConnection,
  accountGroupSummary,
  appRowText,
  appStatus,
  applePermissions,
  importEntryView,
  importStatus,
  type Account,
  type AccountConnection,
  type AccountConnectionAction,
  type AppEntry,
  type BrandView,
  type PendingEntry,
} from '../../lib/settingsBrands.js';
import { ImportEntry } from './ImportEntry';
import { setAsideTotal, type SetAsideCounts } from '../../lib/sourceSetAside.js';
import {
  googleEntryActions,
  googleActionLabel,
  type GoogleAccountAction,
  type GoogleRowSource,
} from '../../lib/googleAccountStates.js';
import { whatsappAccountActions, type WhatsappAccountAction } from '../whatsapp/WhatsappAccountRows.js';
import {
  CONTEXT_CHOICES,
  obsidianVaultActions,
  type ObsidianVaultAction,
  type VaultContext,
} from '../obsidian/ObsidianSettings.js';
import {
  SLACK_ACTION_LABEL,
  SLACK_DELETIONS_NOTE,
  SLACK_FILES_NOTE,
  reclaimLine,
  slackAccountActions,
  type SlackAccountAction,
} from '../slack/SlackAccountRows.js';
import { connectButtonLabel, connectorCopy, connectorLabel, shouldShowHint } from '../../lib/connectorCopy.js';
import { isRetentionSource, type SettingsActions } from '../../lib/useSettingsActions.js';
import type { RetentionSource } from '../DisconnectDialog.js';
import { BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/imessageBackfill.js';
import { BACKFILL_WINDOW_OPTIONS as GMAIL_BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/backfillWindow.js';
import { historyCountText } from '../../../../shared/web/sourceFailureCopy.js';
import { formatRecordDate } from '../../lib/listDate.js';
import { useEffect, useId, useRef, useState } from 'react';
import { BrandTile } from './BrandTile.js';
import { SignedInChooser } from './SignedInChooser.js';
import {
  BROWSER_ACCOUNT_STATE_LABELS,
  BROWSER_CHECK_AGAIN_LABEL,
  isBrowserSource,
  type BrowserProvider,
} from '../../../../shared/web/browserSession.js';
import {
  microsoftAccountActions,
  microsoftActionLabel,
  type MicrosoftAccountAction,
} from '../../lib/microsoftAccountStates.js';

const DEK: Record<BrandView['id'], ReactNode> = {
  apple: (
    <>
      Brief reads Mail, Notes, Calendar and Contacts from your Apple Account in iCloud, and Messages on this Mac. It
      writes only the mail drafts and messages you write, sends them when you ask, and never changes notes, events or
      cards.
    </>
  ),
  google: (
    <>
      Brief reads Gmail, Calendar, Contacts and Drive. It writes only the Gmail drafts you write, sends them when you
      ask, and stars in Gmail the messages you star.
    </>
  ),
  microsoft: (
    <>
      Brief reads mail from your Microsoft accounts, personal and work or school. It writes only the Outlook drafts you
      write, sends them when you ask, and flags in Outlook the messages you star.
    </>
  ),
  whatsapp: (
    <>
      Brief links 1 number as a WhatsApp linked device. It reads direct and group chats, and sends messages, files and
      reactions only when you explicitly choose those actions in Chat.
    </>
  ),
  obsidian: (
    <>Brief reads each vault’s notes in place, checks them about once a minute while open, and never changes a file.</>
  ),
  slack: (
    <>
      Brief signs in to each workspace as you and reads the DMs, group DMs and channels you choose, at a modest pace.
      Choose Send to post text and person mentions to an existing conversation or thread, or choose a reaction to add
      it. An import never reacts.
    </>
  ),
};

interface PageProps {
  brand: BrandView;
  actions: SettingsActions;
  reviewAccount?: string | null | undefined;
}

export function BrandPage({ brand, actions, reviewAccount }: PageProps): JSX.Element {
  const off = actions.statusAvailability !== 'current' || actions.busy;
  // What a new vault holds is chosen before Add Obsidian vault (Mixed preselected, D100).
  const [vaultContext, setVaultContext] = useState<VaultContext>('ambiguous');
  return (
    <section
      className="settings-brand"
      aria-labelledby="settings-brand-title"
      data-testid={`settings-brand-${brand.id}`}
    >
      <header className="settings-head">
        <div className="settings-head__title">
          <BrandTile id={brand.id} label={brand.label} large />
          <h2 id="settings-brand-title" className="page__title">
            {brand.label}
          </h2>
        </div>
      </header>
      <p className="settings-dek">{DEK[brand.id]}</p>
      {brand.pending.map((p) => (
        <PendingLine key={p.op.operationId} entry={p} actions={actions} />
      ))}
      {brand.id === 'apple' ? (
        <AppleBody brand={brand} actions={actions} off={off} />
      ) : brand.id === 'google' ? (
        <GoogleBody brand={brand} actions={actions} off={off} reviewAccount={reviewAccount} />
      ) : brand.id === 'whatsapp' ? (
        <WhatsappBody brand={brand} actions={actions} off={off} />
      ) : brand.id === 'slack' ? (
        <SlackBody brand={brand} actions={actions} off={off} />
      ) : brand.id === 'microsoft' ? (
        <MicrosoftBody brand={brand} actions={actions} off={off} />
      ) : (
        <ObsidianBody brand={brand} actions={actions} off={off} context={vaultContext} setContext={setVaultContext} />
      )}
      <SourceNotes brand={brand} actions={actions} />
      {brand.id === 'obsidian' ? (
        <div className="settings-head__actions settings-brand__add">
          <ObsidianAdd actions={actions} off={off} context={vaultContext} />
        </div>
      ) : null}
    </section>
  );
}

/* ─── Shared parts ───────────────────────────────────────────────────── */

/** A titled part of a brand page that is not an account: This Mac, or the choice for new Obsidian vaults. */
function Block({
  title,
  detail,
  children,
  testId,
}: {
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
  testId?: string;
}): JSX.Element {
  return (
    <section className="settings-account" data-testid={testId}>
      <header className="settings-account__head">
        <div className="settings-account__who">
          <h3 className="settings-account__title">{title}</h3>
          {detail ? <p className="settings-account__detail">{detail}</p> : null}
        </div>
      </header>
      {children}
    </section>
  );
}

/** Accounts stay visible on first open. The control keeps their count and an urgent state in view. */
function AccountGroup({
  brand,
  blocks = brand.blocks,
  syncStatuses = [],
  children,
}: {
  brand: BrandView;
  blocks?: BrandView['blocks'];
  syncStatuses?: readonly SourceSyncSnapshot[];
  children: ReactNode;
}): JSX.Element {
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  if (blocks.length <= 1) return <>{children}</>;
  return (
    <section className="settings-account-group" aria-label={`${brand.label} accounts`}>
      <Button
        type="button"
        variant="ghost"
        className="settings-accounts-toggle"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded((old) => !old)}
        data-testid={`settings-page-accounts-${brand.id}-toggle`}
      >
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        {accountGroupSummary({ id: brand.id, blocks }, syncStatuses)}
      </Button>
      <div id={id}>{expanded && children}</div>
    </section>
  );
}

/** The accounts of a block, for its kind control. */
function kindTarget(brand: BrandView['id'], block: BrandView['blocks'][number]) {
  return {
    brand,
    groupKey: block.key,
    title: block.title,
    accountIds: block.members.map((member) => member.accountId),
  };
}

interface Checks {
  rows: readonly SourceSyncSnapshot[];
  stale: boolean;
}

/** The check rows for one source, or one source account. */
function checksOf(actions: SettingsActions, source: string, accountId?: string | undefined): Checks {
  return {
    rows: actions.syncStatuses.filter(
      (row) => row.source === source && (accountId === undefined || row.accountId === accountId),
    ),
    stale: actions.syncStale,
  };
}

/**
 * One app of an account: logo, name, a Status Mark with its count and last
 * check ("Connected · 6 messages · checked just now"), a Small line for what
 * still waits or failed, and its actions. A source with several accounts on
 * one row (an Apple app row) lists each account's check instead.
 */
function AppRow({
  entry,
  actions,
  meta,
  notes,
  testId,
  status,
  checks,
  imports = true,
}: {
  entry: AppEntry;
  actions?: ReactNode;
  meta?: ReactNode;
  notes?: ReactNode;
  testId?: string | undefined;
  status?: { kind: Parameters<typeof StatusMark>[0]['kind']; text: string } | undefined;
  checks?: Checks | undefined;
  /** False where the account's own block shows its import (an Apple app row with accounts). */
  imports?: boolean;
}): JSX.Element {
  const one = checks?.rows.length === 1 ? checks.rows[0]! : null;
  // While an import lives (or the row has just caught up) the import's words lead (show-import-progress D8).
  const s = status ?? (imports ? importStatus(entry, one) : null) ?? appStatus(entry);
  const parts = one ? freshnessParts(one, Date.now(), checks!.stale) : null;
  // A stale read keeps its stale label and hides the entry rather than show it as current.
  const entryView = imports && one && !checks!.stale ? importEntryView(entry, one, Date.now()) : null;
  return (
    <div className="settings-app" data-testid={testId}>
      <SourceLogo source={entry.source} size={20} className="settings-app__logo" />
      <div className="settings-app__main">
        <p className="settings-app__name">{entry.app}</p>
        <StatusMark kind={s.kind} testId={testId ? `${testId}-status` : undefined}>
          {parts ? `${s.text} · ${parts.checked}` : s.text}
        </StatusMark>
        {entryView ? <ImportEntry view={entryView} testId={testId ? `${testId}-import` : undefined} /> : null}
        {meta || parts?.detail || (checks && checks.rows.length > 1) ? (
          <div className="settings-app__meta">
            {meta}
            {parts?.detail ? (
              <p className="settings-note" data-testid={`freshness-${one!.accountId}`}>
                {parts.detail}
              </p>
            ) : null}
            {checks && checks.rows.length > 1 ? <SourceFreshness rows={checks.rows} stale={checks.stale} /> : null}
          </div>
        ) : null}
      </div>
      {actions ? <div className="settings-app__actions">{actions}</div> : null}
      {notes ? <div className="settings-app__notes">{notes}</div> : null}
    </div>
  );
}

/** One Primary per region (docs/DESIGN.md "Buttons"): the brand's add action; app-row actions are Secondary. */
function Act({
  children,
  onClick,
  disabled,
  testId,
  kind = 'secondary',
  title,
}: {
  children: ReactNode;
  onClick(): void;
  disabled?: boolean | undefined;
  testId?: string | undefined;
  kind?: 'primary' | 'secondary';
  title?: string | undefined;
}): JSX.Element {
  return (
    <Button
      type="button"
      size="compact"
      variant={kind === 'primary' ? 'default' : 'secondary'}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      title={title}
    >
      {children}
    </Button>
  );
}

function Failure({ children, testId }: { children: ReactNode; testId?: string | undefined }): JSX.Element {
  return (
    <p className="settings-failure" role="note" data-testid={testId}>
      {children}
    </p>
  );
}

function Note({ children, testId }: { children: ReactNode; testId?: string | undefined }): JSX.Element {
  return (
    <p className="settings-note" data-testid={testId}>
      {children}
    </p>
  );
}

function WindowSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: number;
  options: ReadonlyArray<{ days: number; label: string }>;
  onChange(days: number): void;
  disabled: boolean;
  testId: string;
}): JSX.Element {
  const controlId = useId();
  return (
    <FormField controlId={controlId} label={label} className="settings-window">
      {(attributes) => (
        <select
          {...attributes}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          data-testid={testId}
        >
          {options.map((opt) => (
            <option key={opt.days} value={opt.days}>
              {opt.label}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

/** A keep or delete Disconnect that has not finished, with its Retry. */
function PendingLine({ entry, actions }: { entry: PendingEntry; actions: SettingsActions }): JSX.Element {
  const { op, source } = entry;
  const off = actions.statusAvailability !== 'current' || actions.busy || actions.retentionPending;
  return (
    <div className="settings-pending" data-testid={`pending-retention-${source}`}>
      <StatusMark kind="busy">
        {op.mode === 'keep'
          ? `${connectorLabel(source)}: disconnection is not finished. Imported data is kept in Brief.`
          : `${connectorLabel(source)}: deleting imported data is not finished.`}
      </StatusMark>
      <Act
        disabled={off}
        onClick={() => void actions.onRetryRetention(source, op.operationId)}
        testId={`retry-retention-${source}`}
      >
        {actions.disconnecting === source && actions.retentionPending
          ? 'Retrying…'
          : op.mode === 'keep'
            ? 'Retry disconnection'
            : 'Retry deletion'}
      </Act>
    </div>
  );
}

interface MenuAction {
  label: string;
  onSelect(): void;
  testId: string;
}

/**
 * An app row's overflow menu (docs/DESIGN.md "App row"): the actions that
 * change an app already on, such as Reimport and Disconnect…, behind one
 * compact "More". The action that turns an app on stays a button.
 */
function More({
  items,
  disabled,
  label,
  testId,
}: {
  items: readonly MenuAction[];
  disabled: boolean;
  label: string;
  testId: string;
}): JSX.Element | null {
  if (!items.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          className="settings-more"
          disabled={disabled}
          aria-label={`More actions for ${label}`}
          data-testid={testId}
        >
          More <Icon name="expand_more" size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={`More actions for ${label}`}>
        {items.map((item) => (
          <DropdownMenuItem key={item.testId} onSelect={item.onSelect} data-testid={item.testId}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ─── Connect block and account block (clarify-source-connection-settings D3 to D6) ─── */

/**
 * The connect block of a brand that signs in through the browser, after its account blocks. The phase comes from
 * main. Connect and Try again run the brand's Connect, as the earlier Add button did. Cancel ends the sign-in of the
 * source that started it. The list of signed-in accounts to choose from shows in the block after the result
 * `several-signed-in`, and under it while the user has not chosen.
 */
function BrandConnect({
  provider,
  source,
  actions,
  off,
  window,
  connectId,
  limitReached = null,
  additionalAccount = false,
  onReconnect,
}: {
  provider: BrowserProvider;
  /** The source whose Connect signs in a new account. */
  source: string;
  actions: SettingsActions;
  off: boolean;
  window: ConnectImportWindow;
  /** The test id of Connect and Try again (the earlier Add button's id). */
  connectId: string;
  limitReached?: { label: string } | null;
  additionalAccount?: boolean;
  /** Signs in 1 held account again, for Try again after a failed Sign in again. */
  onReconnect?: ((accountKey: string) => void) | undefined;
}): JSX.Element {
  // A result shows only for a sign-in that ran while the page was open (SBA: until the user leaves the page).
  const progress = useBrowserSignInProgress(provider, { sinceMount: true });
  const started = progress?.source ?? source;
  const chooser = {
    choice: actions.signedInChoices.find((choice) => choice.provider === provider) ?? null,
    busy: actions.signedInBusy || off,
    onConnect: (from: string, keys: readonly string[]) => void actions.onConnectSignedIn(from, keys),
    onDismiss: actions.onDismissSignedIn,
  };
  const connect = (): void => void actions.onConnect(source);
  return (
    <>
      <ConnectBlock
        provider={provider}
        progress={progress}
        onConnect={connect}
        onCancel={() => void actions.onCancelConnect(started)}
        onTryAgain={() =>
          progress?.mode === 'reconnect' && progress.accountKey && onReconnect
            ? onReconnect(progress.accountKey)
            : connect()
        }
        limitReached={limitReached}
        additionalAccount={additionalAccount}
        chooser={chooser}
        importWindow={window}
        disabled={off}
        actionTestIds={{ connect: connectId, 'try-again': connectId, cancel: `cancel-${started}` }}
      />
      {connectBlockChoosing(provider, progress) ? null : <SignedInChooser {...chooser} />}
    </>
  );
}

/** The sync rows of the members of 1 account block. */
function syncOfBlock(actions: SettingsActions, block: BrandView['blocks'][number]): SourceSyncSnapshot[] {
  return actions.syncStatuses.filter((row) =>
    block.members.some((member) => member.source === row.source && member.accountId === row.accountId),
  );
}

/** The connection of 1 account block (D4): its status line and its 1 action. */
function blockConnection(actions: SettingsActions, block: BrandView['blocks'][number]): AccountConnection {
  return accountConnection({ apps: block.apps, sync: syncOfBlock(actions, block) });
}

/**
 * Work, Personal or Both for one account (add-account-modes D8): what the sidebar's Work and Personal modes show.
 * A block of several source accounts (one Google account) has one kind: the control sets each of them.
 */
function useKindControl(target: {
  brand: BrandView['id'];
  groupKey: string;
  title: string;
  accountIds: readonly string[];
}): AccountBlockProps['kind'] {
  const { brand, groupKey, title, accountIds } = target;
  const { kinds } = useAccountModeView();
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [groupKey]);
  if (!accountIds.length) return undefined;
  const held = accountIds.map((id) => kinds.find((row) => row.accountId === id)?.kind);
  const value = held[0] && held.every((kind) => kind === held[0]) ? held[0] : null;
  const mixed = value === null && held.every((kind) => kind !== undefined);
  return {
    label: `What ${title} is for`,
    value,
    onChange: (kind) => {
      setFailed(false);
      const save =
        brand === 'obsidian'
          ? chooseObsidianVaultKind(groupKey, accountIds[0]!, kind)
          : chooseAccountGroupKind(brand, groupKey, kind);
      void save.catch(() => {
        if (mounted.current) setFailed(true);
      });
    },
    note:
      mixed || failed ? (
        <>
          {mixed ? <span className="settings-note">Mixed choices</span> : null}
          {failed ? (
            <p role="alert" className="settings-note">
              Could not save {title}. Try again.
            </p>
          ) : null}
        </>
      ) : undefined,
  };
}

/**
 * 1 account of a brand in the account block (D3): its name and kind, the connection status line with its 1 action,
 * View imported data, Disconnect… where the account allows it, its app rows and its pending operations. Check again
 * reads the page of the app that stopped once more, for every provider (make-source-imports-resilient D12).
 */
function BrandAccount({
  brand,
  block,
  actions,
  lock,
  testId,
  connection,
  apps,
  onSignIn,
  onConnectKept,
  statusIds,
  onDisconnect,
  disconnectId,
  targeted = false,
  children,
}: {
  brand: BrandView;
  block: BrandView['blocks'][number];
  actions: SettingsActions;
  lock: boolean;
  testId: string;
  connection: AccountConnection;
  apps: AccountAppRowView[];
  /** Sign in again: the account's browser session ended. */
  onSignIn?: (() => void) | undefined;
  /** Connect: the account is disconnected and its data is kept. */
  onConnectKept?: (() => void) | undefined;
  statusIds?: Partial<Record<AccountConnectionAction, string>> | undefined;
  onDisconnect?: (() => void) | undefined;
  disconnectId?: string | undefined;
  targeted?: boolean;
  children?: ReactNode;
}): JSX.Element {
  const kind = useKindControl(kindTarget(brand.id, block));
  const changed = block.apps.find((app) => app.account?.id && app.account.state === 'needs-update');
  const importing = block.apps.some((app) =>
    activeImport(app, checksOf(actions, app.source, app.account?.id || app.retained?.id)),
  );
  const run = (action: AccountConnectionAction): void => {
    if (action === 'check-again') {
      if (changed) void actions.onCheckBrowserAccount(changed.source, changed.account!.id);
    } else if (action === 'sign-in-again') onSignIn?.();
    else onConnectKept?.();
  };
  return (
    <AccountBlock
      title={block.title}
      detail={block.detail ?? undefined}
      source={block.apps[0]!.source}
      testId={testId}
      now={Date.now()}
      connection={connection.state === 'connected' && importing ? { ...connection, checkedAt: null } : connection}
      onConnectionAction={run}
      statusBusy={block.members.some((member) => member.accountId === actions.checkingAccount)}
      kind={kind}
      contentTo={`/content?scopeBrand=${brand.id}&scopeAccount=${encodeURIComponent(block.key)}`}
      onDisconnect={onDisconnect}
      disabled={lock}
      apps={apps}
      targeted={targeted}
      testIds={{ disconnect: disconnectId, statusAction: statusIds }}
    >
      {block.pending.map((p) => (
        <PendingLine key={p.op.operationId} entry={p} actions={actions} />
      ))}
      {children}
    </AccountBlock>
  );
}

/** The account states in which an app row says only what Brief holds: the account's status line says the rest. */
const HOLDING: ReadonlySet<Account['state']> = new Set<Account['state']>([
  'connected',
  'disconnected-retained',
  'replaced',
  'reconnect-needed',
  'sign-in-needed',
  'sign-in-again',
  'needs-update',
]);

/** A sign-in gate takes precedence over progress left by an earlier import. */
function signInBlocksImport(account: Account | null | undefined): boolean {
  return (
    account?.state === 'sign-in-needed' || account?.state === 'sign-in-again' || account?.state === 'reconnect-needed'
  );
}

/** A stopped account cannot inherit a running snapshot from its last import. */
function accountBlocksImport(account: Account | null | undefined, checks: Checks): boolean {
  return (
    (!!account && account.state !== 'connected' && account.state !== 'importing') ||
    (!checks.stale && checks.rows.some((row) => row.status === 'reconnect-required'))
  );
}

/** Current account state or live row progress can show an import; a blocked row cannot. */
function activeImport(entry: AppEntry, checks: Checks): boolean {
  if (accountBlocksImport(entry.account, checks)) return false;
  const one = !checks.stale && checks.rows.length === 1 ? checks.rows[0] : null;
  if (one?.waitingBehind || one?.progress?.failed) return false;
  return entry.account?.state === 'importing' || !!one?.progress;
}

/** A sync row without its running import, for a status read that is not current. */
function settled(row: SourceSyncSnapshot): SourceSyncSnapshot {
  const copy = { ...row };
  delete copy.progress;
  return copy;
}

/**
 * What 1 app row says (D5): the count in the app's own noun with the reach and the last check, "Importing" with the
 * count so far while an import runs, and the app's own state when it is not simply on (not imported, paused, kept,
 * deleting). A count is known when it is above 0 or when a check of the account has completed (its sync row or its
 * own last check); else it reads "Counting…", never 0. A row that holds set-aside parts says them in its sentence,
 * with the mark need, and gives their counts for the action that shows them (D7).
 */
function appRowState(
  entry: AppEntry,
  checks: Checks,
  now: number,
): { kind: StatusMarkKind; label: string; detail: string; setAside?: SetAsideCounts } {
  const one = checks.rows.length === 1 ? checks.rows[0]! : null;
  const blocked = accountBlocksImport(entry.account, checks);
  const live = one && !checks.stale && !blocked ? one : null;
  const running = entry.account?.state === 'importing' && !blocked;
  const p = live?.progress;
  if (live && (live.waitingBehind || (p && (p.failed || p.readingDone || p.step === 'listing')))) {
    const s = importStatus(entry, live)!;
    return { kind: s.kind, label: s.text, detail: '' };
  }
  const held = entry.account?.count ?? entry.retained?.count ?? null;
  // A check of the account completed: a scheduled check (the sync row), or the account's own last check (a vault's
  // last walk), which comes before the first scheduled check.
  const checked = (one?.lastSuccessAt ?? null) !== null || (entry.account?.lastCheck ?? null) !== null;
  const count = held !== null && (held > 0 || checked) ? held : null;
  const setAside = entry.account?.setAside ?? entry.retained?.setAside;
  const text = appRowText(
    {
      source: entry.source,
      count,
      sync: live ?? (one ? settled(one) : null),
      setAside,
      blocked,
      running,
    },
    now,
  );
  if (p || running) return { kind: 'busy', label: text.label, detail: text.detail };
  const on = entry.retained
    ? entry.retained.enabled && !entry.retained.cleanup && entry.state.status === 'connected'
    : entry.account
      ? entry.account.state === 'connected'
      : entry.state.status === 'connected';
  const holding = blocked || (entry.account ? HOLDING.has(entry.account.state) : on);
  if (holding && setAside && setAsideTotal(setAside) > 0)
    return { kind: on ? 'need' : 'off', label: text.label, detail: text.detail, setAside };
  if (holding)
    return {
      kind: on ? 'on' : 'off',
      label:
        count !== null &&
        entry.account &&
        ['needs-update', 'sign-in-needed', 'sign-in-again', 'reconnect-needed', 'disconnected-retained'].includes(
          entry.account.state,
        )
          ? `${text.label} kept`
          : text.label,
      detail: text.detail,
    };
  const s = appStatus(entry);
  return { kind: s.kind, label: s.text, detail: text.detail };
}

/**
 * 1 app row of an account block: what Brief holds, the import entry while an import lives, what still waits or
 * failed, the page's own lines (`meta`, `notes`) and the app's actions.
 */
function appRow({
  entry,
  checks,
  now,
  testId,
  actions,
  meta,
  notes,
}: {
  entry: AppEntry;
  checks: Checks;
  now: number;
  testId: string;
  actions?: ReactNode;
  meta?: ReactNode;
  notes?: ReactNode;
}): AccountAppRowView {
  const one = checks.rows.length === 1 ? checks.rows[0]! : null;
  const state = appRowState(entry, checks, now);
  const accountId = entry.account?.id || entry.retained?.id;
  const blocked = accountBlocksImport(entry.account, checks);
  // A stale read keeps its stale label and hides the entry rather than show it as current.
  const entryView = one && !checks.stale && !blocked ? importEntryView(entry, one, now) : null;
  const parts = one && !blocked ? freshnessParts(one, now, checks.stale) : null;
  const lines =
    entryView || meta || parts?.detail || checks.rows.length > 1 || notes ? (
      <>
        {entryView ? <ImportEntry view={entryView} testId={`${testId}-import`} /> : null}
        {meta}
        {parts?.detail ? (
          <p className="settings-note" data-testid={`freshness-${one!.accountId}`}>
            {parts.detail}
          </p>
        ) : null}
        {checks.rows.length > 1 && !blocked ? <SourceFreshness rows={checks.rows} stale={checks.stale} /> : null}
        {notes}
      </>
    ) : undefined;
  return {
    source: entry.source,
    name: entry.app,
    kind: state.kind,
    label: state.label,
    detail: state.detail,
    testId,
    ...(state.setAside && accountId ? { setAside: { accountId, counts: state.setAside } } : {}),
    ...(actions ? { actions } : {}),
    ...(lines ? { meta: lines } : {}),
  };
}

/** Source-level copy that belongs to no single account: hints, revoke links, errors of a source without accounts. */
function SourceNotes({ brand, actions }: { brand: BrandView; actions: SettingsActions }): JSX.Element | null {
  // On the Apple page Messages has its own row in This Mac; the iCloud apps have their notes here.
  const statuses = brand.id === 'apple' ? brand.statuses.filter((s) => isBrowserSource(s.id)) : brand.statuses;
  const notes = statuses.flatMap((s) => {
    const copy = connectorCopy(s.id);
    const out: ReactNode[] = [];
    if (brand.id === 'google' && shouldShowHint(copy, actions.statuses) && copy.hint && s.id !== 'google-drive')
      out.push(<Note key={`hint-${s.id}`}>{copy.hint}</Note>);
    if (!s.accounts?.length && s.status !== 'connected' && s.error && s.cleanup !== 'pending')
      out.push(
        <Failure key={`error-${s.id}`} testId={`status-note-${s.id}`}>
          {s.error}
        </Failure>,
      );
    // Kept iCloud data with no Apple Account block to hold it: its Delete imported data is here.
    const entry = brand.id === 'apple' ? brand.mac.find((each) => each.source === s.id) : undefined;
    if (
      entry &&
      keptSourceData(entry) &&
      !brand.blocks.some((block) => block.apps.some((app) => app.synthetic && app.source === s.id))
    )
      out.push(
        <KeptSourceData
          key={`kept-${s.id}`}
          entry={entry}
          actions={actions}
          off={actions.statusAvailability !== 'current' || actions.busy}
        />,
      );
    const revoke = actions.revokeUrls[s.id];
    if (revoke)
      out.push(
        <InlineAction
          key={`revoke-${s.id}`}
          type="button"

          onClick={() => void actions.onRevoke(revoke)}
          data-testid={`revoke-${s.id}`}
        >
          {copy.revokeLink}
        </InlineAction>,
      );
    return out;
  });
  return notes.length ? <div className="settings-notes">{notes}</div> : null;
}

/* ─── Apple ──────────────────────────────────────────────────────────── */

/**
 * The Apple page (SBA "The Apple page reflects this Mac"): the Apple Account in 1 account block with its iCloud Mail,
 * Contacts, Calendar and Notes rows, the connect block of the 1 Apple Account, then This Mac: Full Disk Access and
 * Messages. Disconnect, deletion and Retry stay per source account (docs/DESIGN.md "Grouping rule for Apple"), so they
 * stay on the app rows of the Apple Account. An iCloud app with no account has a not-imported row with Connect, and
 * its kept data its Delete imported data. Notes and Contacts keep Reimport in their More menu. Messages is in This Mac
 * once: "Messages on this Mac" as an account block when Brief holds its account, else its own row.
 */
function AppleBody({ brand, actions, off }: { brand: BrandView; actions: SettingsActions; off: boolean }): JSX.Element {
  const permissions = applePermissions(actions.prefs, actions.statuses);
  const lock = off || actions.retentionPending;
  const now = Date.now();
  const icloud = brand.blocks.filter((block) => block.apps.some((app) => isBrowserSource(app.source)));
  const mac = brand.blocks.filter((block) => !icloud.includes(block));
  const [expanded, setExpanded] = useState(true);
  const groupId = useId();
  const grouped = brand.blocks.length > 1;
  const held = icloud.find((block) => blockConnection(actions, block).state !== 'kept');
  const macEntry = (source: string): AppEntry | undefined => brand.mac.find((entry) => entry.source === source);
  const appleBlock = (block: BrandView['blocks'][number]): JSX.Element => {
    const first = block.apps[0]!;
    const key = first.account?.key ?? first.retained!.id;
    const testId = first.account
      ? `account-${first.account.key}`
      : `retained-account-${first.source}-${first.retained!.id}`;
    const single = block.apps.length === 1 && !isBrowserSource(first.source);
    const retention = (entry: AppEntry, mode: 'disconnect' | 'delete'): void => {
      const id = entry.account?.id ?? entry.retained?.id;
      if (id)
        actions.setRetention({
          source: entry.source as RetentionSource,
          mode,
          key: Date.now(),
          accountId: id,
          accountLabel: entry.account?.label ?? entry.retained?.label ?? block.title,
        });
    };
    const canDisconnect = (entry: AppEntry): boolean =>
      entry.retained
        ? entry.retained.enabled && !entry.retained.cleanup
        : !!entry.account && ['connected', 'importing', 'interrupted'].includes(entry.account.state);
    const apps = block.apps.map((entry) => {
      const { account, retained } = entry;
      const id = account?.id ?? retained?.id;
      const canConnect =
        !entry.synthetic && account && (account.state === 'available' || account.state === 'disconnected-retained');
      const canDelete = retained
        ? !retained.enabled && !retained.cleanup && retained.count > 0
        : account?.state === 'disconnected-retained' && account.count > 0;
      // Reimport of Notes and Contacts, as the earlier app row offered it.
      const reimport =
        !entry.synthetic &&
        (entry.source === 'apple-notes' || entry.source === 'apple-contacts') &&
        canDisconnect(entry);
      const moreItems: MenuAction[] = [];
      if (reimport)
        moreItems.push({
          label: `Reimport ${connectorLabel(entry.source)}`,
          onSelect: () => void actions.onConnect(entry.source),
          testId: `reimport-${entry.source}`,
        });
      if (entry.source === 'apple-mail' && id && canDisconnect(entry))
        moreItems.push({
          label: 'Disconnect…',
          onSelect: () => retention(entry, 'disconnect'),
          testId: `disconnect-apple-mail-${account?.key ?? id}`,
        });
      // Messages on this Mac keeps its own connect steps and notes in its block.
      const messages = single && entry.source === 'imessage';
      return appRow({
        entry,
        checks: checksOf(actions, entry.source, id || '\u0000'),
        now,
        testId: account ? `app-${entry.source}-${account.key}` : `retained-app-${entry.source}-${id}`,
        actions: (
          <>
            {entry.synthetic ? (
              // An iCloud app with no account: Connect turns it on again (the earlier app row's Connect).
              <Act
                disabled={lock || !!entry.state.pendingRetention?.length}
                onClick={() => void actions.onConnect(entry.source)}
                testId={`connect-${entry.source}`}
              >
                Connect
              </Act>
            ) : null}
            {canConnect && (
              <Act
                disabled={lock}
                onClick={() => void actions.onConnect(entry.source, account.key)}
                testId={`connect-account-${account.key}`}
              >
                {account.state === 'available' ? 'Connect' : 'Reimport'}
              </Act>
            )}
            {messages && entry.state.status !== 'connected' ? (
              <MessagesConnect entry={entry} actions={actions} off={off} />
            ) : actions.connectingId === entry.source ? (
              // A sign-in or an import of this app waits: Cancel ends it, as on the earlier app row.
              <Act onClick={() => void actions.onCancelConnect(entry.source)} testId={`cancel-${entry.source}`}>
                Cancel
              </Act>
            ) : null}
            {id && !single && entry.source !== 'apple-mail' && canDisconnect(entry) && (
              <Act
                disabled={lock}
                onClick={() => retention(entry, 'disconnect')}
                testId={`disconnect-account-${account?.key ?? id}`}
              >
                Disconnect…
              </Act>
            )}
            {id && canDelete && (
              <Act
                disabled={lock}
                onClick={() => retention(entry, 'delete')}
                testId={`delete-account-${account?.key ?? id}`}
              >
                {entry.source === 'apple-calendar' ? 'Delete imported events' : 'Delete imported data'}
              </Act>
            )}
            {moreItems.length > 0 ? (
              <More
                label={`${entry.app}, ${block.title}`}
                disabled={lock}
                testId={`more-${entry.source}`}
                items={moreItems}
              />
            ) : null}
          </>
        ),
        notes: entry.synthetic ? (
          keptSourceData(entry) ? (
            <KeptSourceData entry={entry} actions={actions} off={off} />
          ) : null
        ) : messages ? (
          <MacNotes entry={entry} actions={actions} />
        ) : null,
      });
    });
    // Signing in again signs in the 1 Apple Account: main reconnects the held account.
    const signIn = (): void => void actions.onConnect(first.source, first.account?.key ?? key);
    // An operation of Messages that matches no account has no row of its own while the block shows: it is here.
    const unmatched = single ? (macEntry(first.source)?.pending ?? []) : [];
    return (
      <BrandAccount
        key={block.key}
        brand={brand}
        block={block}
        actions={actions}
        lock={lock}
        testId={testId}
        connection={blockConnection(actions, block)}
        onSignIn={signIn}
        onConnectKept={signIn}
        statusIds={{
          'sign-in-again': `reconnect-apple-${key}`,
          'check-again': `check-again-apple-${key}`,
          connect: `connect-apple-${key}`,
        }}
        // An account of 1 app on this Mac (Messages on this Mac) disconnects from its block.
        onDisconnect={single && canDisconnect(first) ? () => retention(first, 'disconnect') : undefined}
        disconnectId={`disconnect-account-${key}`}
        apps={apps}
      >
        {unmatched.map((p) => (
          <PendingLine key={p.op.operationId} entry={p} actions={actions} />
        ))}
      </BrandAccount>
    );
  };
  return (
    <>
      {grouped && (
        <Button
          type="button"
          variant="ghost"
          className="settings-accounts-toggle"
          aria-expanded={expanded}
          aria-controls={`${groupId}-icloud ${groupId}-mac`}
          onClick={() => setExpanded((old) => !old)}
          data-testid="settings-page-accounts-apple-toggle"
        >
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          {accountGroupSummary(brand, actions.syncStatuses)}
        </Button>
      )}
      <div id={`${groupId}-icloud`}>{(!grouped || expanded) && icloud.map(appleBlock)}</div>
      <BrandConnect
        provider="apple"
        additionalAccount={icloud.length > 0}
        source="apple-mail"
        actions={actions}
        off={off}
        window={{
          value: actions.mailBackfillDays,
          onChange: actions.setMailBackfillDays,
          testId: 'apple-mail-backfill-days',
        }}
        connectId="add-apple-account"
        limitReached={held ? { label: held.title } : null}
        onReconnect={(accountKey) => void actions.onConnect('apple-mail', accountKey)}
      />
      <Block title="This Mac" detail="Messages reads this Mac." testId="settings-apple-mac">
        <div data-testid="settings-apple-permissions">
          {permissions.map((p) => (
            <div key={p.id} className="settings-permission" data-testid={`permission-${p.id}`}>
              <div className="settings-app__main">
                <p className="settings-app__name">{p.label}</p>
                <StatusMark kind={p.kind}>
                  {p.text}
                  {p.kind === 'on' ? ` · ${p.uses}` : ` · for ${p.uses}`}
                </StatusMark>
              </div>
              <Act onClick={() => void actions.onRevoke(p.url)} testId={`open-settings-${p.id}`}>
                Open System Settings
              </Act>
            </div>
          ))}
        </div>
        <div id={`${groupId}-mac`}>{(!grouped || expanded) && mac.map(appleBlock)}</div>
        {brand.mac
          .filter(
            (entry) =>
              !isBrowserSource(entry.source) &&
              !mac.some((block) => block.apps.some((app) => app.source === entry.source)),
          )
          .map((entry) => (
            <MacRow key={entry.source} entry={entry} actions={actions} off={off} />
          ))}
      </Block>
    </>
  );
}

/**
 * True for an app that holds no account and keeps imported data, or whose deletion is not finished: its source-level
 * Delete imported data or Retry deletion.
 */
function keptSourceData(entry: AppEntry): boolean {
  const s = entry.state;
  return (
    isRetentionSource(s.id) &&
    !s.pendingRetention?.length &&
    !s.accounts?.length &&
    !s.retainedAccounts?.length &&
    s.status !== 'connected' &&
    (!!s.retainedData || s.cleanup === 'pending')
  );
}

/** The kept data of an app that holds no account, with Delete imported data or Retry deletion. */
function KeptSourceData({
  entry,
  actions,
  off,
}: {
  entry: AppEntry;
  actions: SettingsActions;
  off: boolean;
}): JSX.Element {
  const s = entry.state;
  const id = s.id;
  return (
    <div className="settings-retained" data-testid={`retained-${id}`}>
      <span>
        {s.cleanup === 'pending'
          ? 'Deleting imported data is not finished; Brief will retry.'
          : 'Imported data is kept in Brief. Browse it in Content.'}
      </span>
      <Act
        disabled={off || actions.retentionPending}
        onClick={() => actions.setRetention({ source: id as RetentionSource, mode: 'delete', key: Date.now() })}
        testId={`delete-data-${id}`}
      >
        {s.cleanup === 'pending' ? 'Retry deletion' : 'Delete imported data'}
      </Act>
    </div>
  );
}

/** What Messages offers while it is not connected: its import window, Connect, and Cancel while it connects. */
function MessagesConnect({
  entry,
  actions,
  off,
}: {
  entry: AppEntry;
  actions: SettingsActions;
  off: boolean;
}): JSX.Element {
  const s = entry.state;
  const id = s.id;
  return (
    <>
      <WindowSelect
        label="Import"
        value={actions.imessageBackfillDays}
        options={BACKFILL_WINDOW_OPTIONS}
        onChange={actions.setImessageBackfillDays}
        disabled={off}
        testId="imessage-backfill-days"
      />
      <Act
        disabled={off || !!s.pendingRetention?.length}
        onClick={() => void actions.onConnect(id)}
        testId={`connect-${id}`}
      >
        {connectButtonLabel(s)}
      </Act>
      {actions.connectingId === id ? (
        <Act onClick={() => void actions.onCancelConnect(id)} testId={`cancel-${id}`}>
          Cancel
        </Act>
      ) : null}
    </>
  );
}

/** The notes of Messages on this Mac: its failure, its hint and its revoke link. */
function MacNotes({ entry, actions }: { entry: AppEntry; actions: SettingsActions }): JSX.Element {
  const s = entry.state;
  const id = s.id;
  const copy = connectorCopy(id);
  return (
    <>
      {isRetentionSource(id) && s.status !== 'connected' && s.error && s.cleanup !== 'pending' ? (
        s.status === 'error' ? (
          <Failure testId={`status-note-${id}`}>{s.error}</Failure>
        ) : (
          <Note testId={`status-note-${id}`}>{s.error}</Note>
        )
      ) : null}
      {shouldShowHint(copy, actions.statuses) && copy.hint ? <Note>{copy.hint}</Note> : null}
      {actions.revokeUrls[id] ? (
        <InlineAction
          type="button"
          onClick={() => void actions.onRevoke(actions.revokeUrls[id]!)}
          data-testid={`revoke-${id}`}
        >
          {copy.revokeLink}
        </InlineAction>
      ) : null}
    </>
  );
}

/** Messages in This Mac while Brief holds no account of it: its state, its connect steps and its notes. */
function MacRow({ entry, actions, off }: { entry: AppEntry; actions: SettingsActions; off: boolean }): JSX.Element {
  const s = entry.state;
  const id = s.id;
  // Connected with no account row: the status read gave no account (a database that is not open).
  const buttons =
    s.status === 'connected' ? (
      actions.disconnecting === id ? (
        <Act disabled onClick={() => undefined} testId={`disconnect-${id}`}>
          Disconnecting…
        </Act>
      ) : (
        <More
          label={entry.app}
          disabled={off}
          testId={`more-${id}`}
          items={[{ label: 'Disconnect…', onSelect: () => void actions.onDisconnect(id), testId: `disconnect-${id}` }]}
        />
      )
    ) : (
      <MessagesConnect entry={entry} actions={actions} off={off} />
    );
  return (
    <AppRow
      entry={entry}
      testId={`connector-${id}`}
      actions={buttons}
      checks={checksOf(actions, id)}
      meta={
        entry.pending?.length ? (
          <>
            {entry.pending.map((p) => (
              <PendingLine key={p.op.operationId} entry={p} actions={actions} />
            ))}
          </>
        ) : undefined
      }
      notes={
        <>
          {keptSourceData(entry) ? <KeptSourceData entry={entry} actions={actions} off={off} /> : null}
          <MacNotes entry={entry} actions={actions} />
        </>
      }
    />
  );
}

/* ─── Google ─────────────────────────────────────────────────────────── */

/**
 * Each Google account in 1 account block with its Gmail, Calendar, Contacts and Drive rows, then 1 connect block: a
 * browser sign-in connects the 4 apps of the account. Sign in again and Check again are on the account's status line;
 * Disconnect… covers the 4 apps, and Disconnect Drive stays the Drive row's own action (D13).
 */
function GoogleBody({
  brand,
  actions,
  off,
  reviewAccount,
}: {
  brand: BrandView;
  actions: SettingsActions;
  off: boolean;
  reviewAccount?: string | null | undefined;
}): JSX.Element {
  const lock = off || actions.retentionPending;
  const now = Date.now();
  return (
    <>
      <AccountGroup brand={brand} syncStatuses={actions.syncStatuses}>
        {brand.blocks.map((block) => {
          const live = block.apps.find(
            (app) =>
              app.account?.id &&
              ['connected', 'importing', 'interrupted', ...Object.keys(BROWSER_ACCOUNT_STATE_LABELS)].includes(
                app.account.state,
              ),
          );
          const accountKey = block.apps.find((app) => app.account?.id)?.account?.key ?? block.key;
          const apps = block.apps.map((entry) => {
            const account = entry.account!;
            const source = entry.source as GoogleRowSource;
            const run = (action: GoogleAccountAction): void => {
              if (action === 'cancel') void actions.onCancelConnect(source, account.id);
              else if (action === 'delete' || action === 'disconnect')
                // Disconnect Drive (D13) stops Drive alone, with the retention choice of a Disconnect.
                actions.setRetention({
                  source: source as RetentionSource,
                  mode: action,
                  key: Date.now(),
                  accountId: account.id,
                  accountLabel: account.label,
                });
              else void actions.onConnect(source, account.key);
            };
            const checks = checksOf(actions, source, account.id || '\u0000');
            const all = googleEntryActions(account, source).filter(
              (action) => action !== 'cancel' || !accountBlocksImport(account, checks),
            );
            // Turning the app on (or back on) stays a button; changing an app already on goes in More.
            const inMenu = (action: GoogleAccountAction): boolean =>
              action === 'delete' || (action === 'reimport' && account.state !== 'disconnected-retained');
            const buttons = (
              <>
                {all
                  .filter((a) => !inMenu(a))
                  .map((action) => (
                    <Act
                      key={action}
                      disabled={lock}
                      onClick={() => run(action)}
                      testId={`${action}-${source}-${account.key}`}
                    >
                      {googleActionLabel(action, source)}
                    </Act>
                  ))}
                <More
                  label={`${entry.app}, ${block.title}`}
                  disabled={lock}
                  testId={`more-${source}-${account.key}`}
                  items={all.filter(inMenu).map((action) => ({
                    label: googleActionLabel(action, source),
                    onSelect: () => run(action),
                    testId: `${action}-${source}-${account.key}`,
                  }))}
                />
              </>
            );
            return appRow({
              entry,
              checks,
              now,
              testId: `account-${source}-${account.key}`,
              actions: all.length ? buttons : undefined,
              meta:
                source === 'google-drive' ? (
                  <p className="settings-note">
                    Names and details only. While you search, what you type is also sent to Google. Ask can read a
                    file&apos;s text when you ask about it; Brief keeps that text until the file changes or you delete
                    it from Brief.
                  </p>
                ) : undefined,
              notes:
                account.message && account.state === 'interrupted' ? (
                  <Failure testId={`account-note-${source}-${account.key}`}>{account.message}</Failure>
                ) : null,
            });
          });
          return (
            <BrandAccount
              key={block.key}
              brand={brand}
              block={block}
              actions={actions}
              lock={lock}
              testId={`google-account-${accountKey}`}
              connection={blockConnection(actions, block)}
              targeted={reviewAccount === block.key || reviewAccount === accountKey}
              // The account's own Reconnect when its browser session needs a sign-in (google-accounts delta).
              onSignIn={() => void actions.onConnect('gmail', accountKey, true)}
              onConnectKept={() => void actions.onConnect('gmail', accountKey)}
              statusIds={{
                'sign-in-again': `reconnect-google-${accountKey}`,
                'check-again': `check-again-google-${accountKey}`,
                connect: `connect-google-${accountKey}`,
              }}
              onDisconnect={
                live
                  ? () =>
                      actions.setRetention({
                        source: live.source as RetentionSource,
                        mode: 'disconnect',
                        key: Date.now(),
                        accountId: live.account!.id,
                        accountLabel: block.title,
                      })
                  : undefined
              }
              disconnectId={`disconnect-google-${accountKey}`}
              apps={apps}
            />
          );
        })}
      </AccountGroup>
      <BrandConnect
        provider="google"
        additionalAccount={brand.blocks.some((block) => blockConnection(actions, block).state !== 'kept')}
        source="gmail"
        actions={actions}
        off={off}
        window={{
          value: actions.gmailBackfillDays,
          onChange: actions.setGmailBackfillDays,
          testId: 'gmail-backfill-days',
        }}
        connectId="add-google-account"
        onReconnect={(key) => void actions.onConnect('gmail', key, true)}
      />
    </>
  );
}

/* ─── Microsoft ──────────────────────────────────────────────────────── */

/** The states in which an account holds a sign-in or data worth disconnecting. */
const MICROSOFT_DISCONNECTABLE: ReadonlySet<Account['state']> = new Set<Account['state']>([
  'connected',
  'importing',
  'interrupted',
  'reconnect-needed',
  'sign-in-needed',
  'sign-in-again',
  'needs-update',
]);

/**
 * Each Microsoft account in an account block (SBA "The Microsoft page"), then the connect block. Sign in again,
 * Check again and Connect of a kept account are on the status line; the Outlook Mail row keeps Cancel, Reimport and
 * Delete imported mail.
 */
function MicrosoftBody({
  brand,
  actions,
  off,
}: {
  brand: BrandView;
  actions: SettingsActions;
  off: boolean;
}): JSX.Element {
  const lock = off || actions.retentionPending;
  const now = Date.now();
  return (
    <>
      <AccountGroup brand={brand} syncStatuses={actions.syncStatuses}>
        {brand.blocks.map((block) => {
          const entry = block.apps[0]!;
          const account = entry.account!;
          const connection = blockConnection(actions, block);
          // Disconnect needs an imported account (a Microsoft Disconnect names one).
          const disconnectable = account.id !== '' && MICROSOFT_DISCONNECTABLE.has(account.state);
          const run = (action: MicrosoftAccountAction): void => {
            // Cancel pauses this account's running import and keeps its credential, as Gmail's does.
            if (action === 'cancel') void actions.onCancelConnect('outlook-mail', account.id);
            else if (action === 'delete')
              actions.setRetention({
                source: 'outlook-mail',
                mode: 'delete',
                key: Date.now(),
                accountId: account.id,
                accountLabel: account.label,
              });
            else void actions.onConnect('outlook-mail', account.key);
          };
          // The status line holds Sign in again, and Connect of a kept account.
          const checks = checksOf(actions, 'outlook-mail', account.id || '\u0000');
          const all = microsoftAccountActions(account).filter(
            (action) =>
              action !== 'reconnect' &&
              !(action === 'connect' && connection.action === 'connect') &&
              (action !== 'cancel' || !accountBlocksImport(account, checks)),
          );
          // Turning the app on (or back on) stays a button; changing an app already on goes in More.
          const inMenu = (action: MicrosoftAccountAction): boolean => action === 'reimport' || action === 'delete';
          const buttons = (
            <>
              {all
                .filter((a) => !inMenu(a))
                .map((action) => (
                  <Act
                    key={action}
                    disabled={lock}
                    onClick={() => run(action)}
                    testId={`${action}-outlook-mail-${account.key}`}
                  >
                    {microsoftActionLabel(action)}
                  </Act>
                ))}
              <More
                label={`${entry.app}, ${block.title}`}
                disabled={lock}
                testId={`more-outlook-mail-${account.key}`}
                items={all.filter(inMenu).map((action) => ({
                  label: microsoftActionLabel(action),
                  onSelect: () => run(action),
                  testId: `${action}-outlook-mail-${account.key}`,
                }))}
              />
            </>
          );
          const signIn = (): void => void actions.onConnect('outlook-mail', account.key);
          return (
            <BrandAccount
              key={block.key}
              brand={brand}
              block={block}
              actions={actions}
              lock={lock}
              testId={`microsoft-account-${account.key}`}
              connection={connection}
              onSignIn={signIn}
              onConnectKept={signIn}
              statusIds={{
                'sign-in-again': `reconnect-outlook-mail-${account.key}`,
                'check-again': `check-again-outlook-mail-${account.key}`,
                connect: `connect-outlook-mail-${account.key}`,
              }}
              onDisconnect={
                disconnectable
                  ? () =>
                      actions.setRetention({
                        source: 'outlook-mail',
                        mode: 'disconnect',
                        key: Date.now(),
                        accountId: account.id,
                        accountLabel: block.title,
                      })
                  : undefined
              }
              disconnectId={`disconnect-microsoft-${account.key}`}
              apps={[
                appRow({
                  entry,
                  checks,
                  now,
                  testId: `account-outlook-mail-${account.key}`,
                  actions: all.length ? buttons : undefined,
                  notes:
                    account.message && account.state === 'interrupted' ? (
                      <Failure testId={`account-note-outlook-mail-${account.key}`}>{account.message}</Failure>
                    ) : null,
                }),
              ]}
            />
          );
        })}
      </AccountGroup>
      <BrandConnect
        provider="microsoft"
        additionalAccount={brand.blocks.some((block) => blockConnection(actions, block).state !== 'kept')}
        source="outlook-mail"
        actions={actions}
        off={off}
        window={{
          value: actions.outlookBackfillDays,
          onChange: actions.setOutlookBackfillDays,
          testId: 'outlook-backfill-days',
        }}
        connectId="add-microsoft"
        onReconnect={(key) => void actions.onConnect('outlook-mail', key)}
      />
    </>
  );
}

/* ─── WhatsApp ───────────────────────────────────────────────────────── */

const WHATSAPP_LABEL: Record<WhatsappAccountAction, string> = {
  cancel: 'Cancel',
  relink: 'Link again',
  'check-again': BROWSER_CHECK_AGAIN_LABEL,
  disconnect: 'Disconnect…',
  delete: 'Delete imported messages',
};

/**
 * The 1 linked WhatsApp number in its account block (SBA "WhatsApp and Obsidian pages"), with its chats, their older
 * history and the line about files, then the connect block "Link a WhatsApp number". Link again and Check again are on
 * the status line; the chats row keeps Cancel and Delete imported messages.
 */
function WhatsappBody({
  brand,
  actions,
  off,
}: {
  brand: BrandView;
  actions: SettingsActions;
  off: boolean;
}): JSX.Element {
  const lock = off || actions.retentionPending;
  const now = Date.now();
  const pending = !!brand.statuses.find((s) => s.id === 'whatsapp')?.pendingRetention?.length;
  const held = brand.blocks.find((block) => blockConnection(actions, block).state !== 'kept');
  return (
    <>
      {actions.historyAvailability === 'loading' && brand.blocks.length ? (
        <Note>
          Loading WhatsApp history…{Object.keys(actions.whatsappHistory).length ? ' Shown coverage is stale.' : ''}
        </Note>
      ) : null}
      {actions.historyAvailability === 'unavailable' ? (
        <Note>WhatsApp history unavailable; any shown coverage is stale.</Note>
      ) : null}
      <AccountGroup brand={brand} syncStatuses={actions.syncStatuses}>
        {brand.blocks.map((block) => {
          const entry = block.apps[0]!;
          const account = entry.account!;
          const h = actions.whatsappHistory[account.id];
          const waiting = h ? h.pending + h.unanswered : 0;
          // A failed read and a chat that waits until it is read do not wait for the phone (10.5).
          const apart = h
            ? [
                historyCountText('whatsapp-history-unavailable', h.failed ?? 0),
                historyCountText('whatsapp-chat-unread', h.unread ?? 0),
              ].filter(Boolean)
            : [];
          const checks = checksOf(actions, 'whatsapp', account.id);
          const all = whatsappAccountActions(account).filter(
            (action) => action !== 'cancel' || !accountBlocksImport(account, checks),
          );
          const run = (action: WhatsappAccountAction): void => {
            if (action === 'cancel') void actions.onCancelConnect('whatsapp', account.id);
            else if (action === 'disconnect' || action === 'delete')
              actions.setRetention({
                source: 'whatsapp',
                mode: action,
                key: Date.now(),
                accountId: account.id,
                accountLabel: account.label,
              });
            else void actions.onConnect('whatsapp', account.key);
          };
          // Link again, Check again and Disconnect… are the account's; the chats row keeps the rest.
          const rowActions = all.filter((action) => action === 'cancel' || action === 'delete');
          const relink = (): void => run('relink');
          return (
            <BrandAccount
              key={block.key}
              brand={brand}
              block={block}
              actions={actions}
              lock={lock}
              testId={`account-whatsapp-${account.key}`}
              connection={blockConnection(actions, block)}
              onSignIn={relink}
              onConnectKept={relink}
              statusIds={{
                'sign-in-again': `relink-whatsapp-${account.key}`,
                'check-again': `check-again-whatsapp-${account.key}`,
                connect: `relink-whatsapp-${account.key}`,
              }}
              onDisconnect={all.includes('disconnect') ? () => run('disconnect') : undefined}
              disconnectId={`disconnect-whatsapp-${account.key}`}
              apps={[
                appRow({
                  entry,
                  checks,
                  now,
                  testId: `app-whatsapp-${account.key}`,
                  actions: rowActions.length ? (
                    <>
                      {rowActions.map((action) => (
                        <Act
                          key={action}
                          disabled={lock}
                          onClick={() => run(action)}
                          testId={`${action}-whatsapp-${account.key}`}
                        >
                          {WHATSAPP_LABEL[action]}
                        </Act>
                      ))}
                    </>
                  ) : undefined,
                  meta: (
                    <>
                      {h && h.chats > 0 ? (
                        <p className="settings-note">
                          Older history: {h.reached + h.exhausted} of {h.chats} chats complete
                          {waiting ? `, ${waiting} waiting for your phone` : ''}
                          {apart.map((part) => `, ${part}`).join('')}
                        </p>
                      ) : null}
                      <p className="settings-note">
                        Brief downloads message attachments under 25 MB automatically. Choose Download for larger files
                        or files with an unknown size.
                      </p>
                    </>
                  ),
                  notes:
                    account.message && account.state !== 'reconnect-needed' && !signInBlocksImport(account) ? (
                      <Failure testId={`account-note-whatsapp-${account.key}`}>{account.message}</Failure>
                    ) : null,
                }),
              ]}
            />
          );
        })}
      </AccountGroup>
      <BrandConnect
        provider="whatsapp"
        additionalAccount={!!held}
        source="whatsapp"
        actions={actions}
        off={off || pending}
        window={{
          value: actions.whatsappBackfillDays,
          onChange: actions.setWhatsappBackfillDays,
          testId: 'whatsapp-backfill-days',
        }}
        connectId="add-whatsapp-account"
        limitReached={held ? { label: held.title } : null}
        onReconnect={(key) => void actions.onConnect('whatsapp', key)}
      />
    </>
  );
}

/* ─── Obsidian ───────────────────────────────────────────────────────── */

const OBSIDIAN_LABEL: Record<ObsidianVaultAction, string> = {
  cancel: 'Cancel',
  reimport: 'Reimport',
  disconnect: 'Disconnect…',
  delete: 'Delete imported notes',
};

function ObsidianAdd({
  actions,
  off,
  context,
}: {
  actions: SettingsActions;
  off: boolean;
  context: VaultContext;
}): JSX.Element {
  return (
    <Act
      kind="primary"
      disabled={off}
      onClick={() => void actions.onObsidian(() => brief().connectConnector('obsidian', { context }))}
      testId="add-obsidian-vault"
    >
      Add Obsidian vault
    </Act>
  );
}

function ObsidianBody({
  brand,
  actions,
  off,
  context,
  setContext,
}: {
  brand: BrandView;
  actions: SettingsActions;
  off: boolean;
  context: VaultContext;
  setContext(value: VaultContext): void;
}): JSX.Element {
  const lock = off || actions.retentionPending;
  const now = Date.now();
  return (
    <>
      <AccountGroup brand={brand} syncStatuses={actions.syncStatuses}>
        {brand.blocks.map((block) => {
          const entry = block.apps[0]!;
          const account = entry.account!;
          const checks = checksOf(actions, 'obsidian', account.id);
          const all = obsidianVaultActions(account).filter(
            (action) => action !== 'cancel' || !accountBlocksImport(account, checks),
          );
          const run = (action: ObsidianVaultAction): void => {
            if (action === 'cancel') void actions.onCancelConnect('obsidian', account.id);
            else if (action === 'reimport')
              void actions.onObsidian(() => brief().connectConnector('obsidian', { accountKey: account.key }));
            else
              actions.setRetention({
                source: 'obsidian',
                mode: action === 'delete' ? 'delete' : 'disconnect',
                key: Date.now(),
                accountId: account.id,
                accountLabel: account.label,
              });
          };
          const connection = blockConnection(actions, block);
          const vaultConnection =
            account.state === 'replaced' && account.message && connection.state === 'unavailable'
              ? { ...connection, reason: { kind: 'need' as const, text: account.message.replace(/\.$/, '') } }
              : connection;
          // Disconnect… is the vault's; the Notes row keeps Cancel, Reimport and Delete imported notes.
          const rowActions = all.filter((action) => action !== 'disconnect');
          return (
            <BrandAccount
              key={block.key}
              brand={brand}
              block={block}
              actions={actions}
              lock={lock}
              testId={`account-obsidian-${account.label}`}
              connection={vaultConnection}
              onDisconnect={all.includes('disconnect') ? () => run('disconnect') : undefined}
              disconnectId={`disconnect-obsidian-${account.label}`}
              apps={[
                appRow({
                  entry,
                  checks,
                  now,
                  testId: `app-obsidian-${account.label}`,
                  actions: rowActions.length ? (
                    <>
                      {rowActions.map((action) => (
                        <Act
                          key={action}
                          disabled={lock}
                          onClick={() => run(action)}
                          testId={`${action}-obsidian-${account.label}`}
                        >
                          {OBSIDIAN_LABEL[action]}
                        </Act>
                      ))}
                    </>
                  ) : undefined,
                  meta: checks.rows.length ? undefined : (
                    <p className="settings-note">
                      Last check {account.lastCheck ? formatRecordDate(account.lastCheck, false) : 'not yet'}
                    </p>
                  ),
                  notes: (
                    <>
                      {account.message && account.state !== 'replaced' ? (
                        <Failure testId={`account-note-obsidian-${account.label}`}>{account.message}</Failure>
                      ) : null}
                      {account.settingsUrl ? (
                        <Act
                          onClick={() => void actions.onRevoke(account.settingsUrl!)}
                          testId={`open-settings-obsidian-${account.label}`}
                        >
                          Open System Settings
                        </Act>
                      ) : null}
                    </>
                  ),
                }),
              ]}
            />
          );
        })}
      </AccountGroup>
      <Block title="For new vaults" testId="settings-obsidian-new">
        <div className="settings-permission">
          <div className="settings-app__main">
            <p className="settings-app__name">This vault holds</p>
            <p className="settings-note">
              Choose before adding a vault. Every note carries this context; you can change it later.
            </p>
          </div>
          <Segmented
            label="What a new vault holds"
            value={context}
            onChange={setContext}
            testId="obsidian-new-context"
            options={CONTEXT_CHOICES.map((c) => ({
              value: c.value,
              label: c.label,
              testId: `obsidian-context-${c.value}`,
              disabled: off,
            }))}
          />
        </div>
        {actions.obsidianNotice ? (
          <p role="alert" className="settings-failure" data-testid="obsidian-notice">
            {actions.obsidianNotice}
          </p>
        ) : null}
      </Block>
    </>
  );
}

/* ─── Slack ──────────────────────────────────────────────────────────── */

/**
 * Each workspace (add-slack-source) in its account block: Sign in again and Check again on the status line,
 * Disconnect… (keep or delete), the Messages row with Choose conversations…, Cancel, a pause by Slack's rate limit with
 * its end and Free up space when old file copies reach 100 MB, and the workspace's own import window. A pause is not a
 * failure; a lost session is. Then the connect block, and the line that deletions in Slack stay in Brief.
 */
function SlackBody({ brand, actions, off }: { brand: BrandView; actions: SettingsActions; off: boolean }): JSX.Element {
  const lock = off || actions.retentionPending;
  const now = Date.now();
  const pending = !!brand.statuses.find((s) => s.id === 'slack')?.pendingRetention?.length;
  return (
    <>
      {actions.slackNotice ? (
        <p role="status" className="settings-note" data-testid="slack-notice">
          {actions.slackNotice}
        </p>
      ) : null}
      <AccountGroup brand={brand} syncStatuses={actions.syncStatuses}>
        {brand.blocks.map((block) => {
          const entry = block.apps[0]!;
          const account = entry.account!;
          const facts = account.slack;
          const live =
            account.state === 'connected' ||
            account.state === 'importing' ||
            account.state === 'interrupted' ||
            account.state === 'reconnect-needed';
          const reclaim =
            live || account.state === 'disconnected-retained' ? reclaimLine(facts?.reclaim ?? null) : null;
          const checks = checksOf(actions, 'slack', account.id);
          const all = slackAccountActions(account).filter(
            (action) => action !== 'cancel' || !accountBlocksImport(account, checks),
          );
          const run = (action: SlackAccountAction): void => {
            if (action === 'cancel') void actions.onCancelConnect('slack', account.id);
            else if (action === 'conversations')
              actions.setSlackPicker({ accountId: account.id, workspace: account.label });
            else if (action === 'disconnect' || action === 'delete')
              actions.setRetention({
                source: 'slack',
                mode: action,
                key: Date.now(),
                accountId: account.id,
                accountLabel: account.label,
              });
            else void actions.onConnect('slack', account.key);
          };
          // Sign in again, Check again and Disconnect… are the workspace's; the Messages row keeps the rest.
          const rowActions = all.filter(
            (action) => action === 'conversations' || action === 'cancel' || action === 'delete',
          );
          const signIn = (): void => run('sign-in');
          return (
            <BrandAccount
              key={block.key}
              brand={brand}
              block={block}
              actions={actions}
              lock={lock}
              testId={`account-slack-${account.key}`}
              connection={blockConnection(actions, block)}
              onSignIn={signIn}
              onConnectKept={signIn}
              statusIds={{
                'sign-in-again': `sign-in-slack-${account.key}`,
                'check-again': `check-again-slack-${account.key}`,
                connect: `sign-in-slack-${account.key}`,
              }}
              onDisconnect={all.includes('disconnect') ? () => run('disconnect') : undefined}
              disconnectId={`disconnect-slack-${account.key}`}
              apps={[
                appRow({
                  entry,
                  checks,
                  now,
                  testId: `app-slack-${account.key}`,
                  actions: rowActions.length ? (
                    <>
                      {rowActions.map((action) => (
                        <Act
                          key={action}
                          disabled={lock}
                          onClick={() => run(action)}
                          testId={`${action}-slack-${account.key}`}
                        >
                          {SLACK_ACTION_LABEL[action]}
                        </Act>
                      ))}
                    </>
                  ) : undefined,
                  meta: (
                    <>
                      <p className="settings-note">{SLACK_FILES_NOTE}</p>
                      {reclaim ? (
                        <div className="settings-retained" data-testid={`slack-reclaim-${account.key}`}>
                          <span>{reclaim}</span>
                          <Act
                            disabled={lock || actions.slackFreeing}
                            onClick={() =>
                              actions.setSlackFreeSpace({
                                accountId: account.id,
                                workspace: account.label,
                                reclaim: { files: facts!.reclaim!.files, bytes: facts!.reclaim!.bytes },
                              })
                            }
                            testId={`free-space-slack-${account.key}`}
                          >
                            Free up space
                          </Act>
                        </div>
                      ) : null}
                    </>
                  ),
                  notes:
                    account.message && account.state !== 'reconnect-needed' && !signInBlocksImport(account) ? (
                      <Note testId={`account-note-slack-${account.key}`}>{account.message}</Note>
                    ) : null,
                }),
              ]}
            >
              {live && facts ? (
                <div className="settings-permission">
                  <div className="settings-app__main">
                    <p className="settings-app__name">Import window</p>
                    <p className="settings-note">
                      A longer window reads older messages of every chosen conversation; a shorter one keeps what was
                      imported.
                    </p>
                  </div>
                  <Segmented
                    label={`Import window for ${block.title}`}
                    value={String(facts.windowDays)}
                    testId={`slack-window-${account.key}`}
                    options={GMAIL_BACKFILL_WINDOW_OPTIONS.map((option) => ({
                      value: String(option.days),
                      label: option.label,
                      disabled: lock,
                      testId: `slack-window-${account.key}-${option.days}`,
                    }))}
                    onChange={(days) => void actions.onSlackWindow(account.id, Number(days))}
                  />
                </div>
              ) : null}
            </BrandAccount>
          );
        })}
      </AccountGroup>
      <BrandConnect
        provider="slack"
        additionalAccount={brand.blocks.some((block) => blockConnection(actions, block).state !== 'kept')}
        source="slack"
        actions={actions}
        off={off || pending}
        window={{
          value: actions.slackBackfillDays,
          onChange: actions.setSlackBackfillDays,
          testId: 'slack-backfill-days',
        }}
        connectId="add-slack-workspace"
        onReconnect={(key) => void actions.onConnect('slack', key)}
      />
      <p className="settings-note" data-testid="slack-deletions-note">
        {SLACK_DELETIONS_NOTE}
      </p>
    </>
  );
}
