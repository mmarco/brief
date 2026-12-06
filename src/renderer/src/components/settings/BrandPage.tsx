/**
 * A brand's Settings page (specs/settings-brand-accounts): the brand's header
 * and add action, at most one brand block, then its accounts, each listing
 * the apps Brief reads from it. Every action runs the same handler the single
 * Settings page ran (lib/useSettingsActions.ts); nothing starts without a
 * click.
 */
import { ACCOUNT_KIND_LABELS, ACCOUNT_KINDS } from '../../../../shared/web/accountMode';
import './brand-account.css';
import { chooseAccountGroupKind, chooseObsidianVaultKind, useAccountModeView } from '../../lib/accountMode';
import { brief } from '../../lib/brief.js';
import type { ReactNode } from 'react';
import { StatusMark } from '../StatusMark.js';
import { DrilldownLink } from '../NavigationLink.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { Segmented } from '../ui/segmented.js';
import { Button, InlineAction } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';
import { SourceFreshness, freshnessParts } from '../SourceFreshness.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu.js';
import { Icon } from '../ui/Icon.js';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus.js';
import {
  appStatus,
  applePermissions,
  gmailSending,
  importEntryView,
  importStatus,
  gmailStarSync,
  outlookStarSync,
  type Account,
  type AppEntry,
  type BrandView,
  type PendingEntry,
} from '../../lib/settingsBrands.js';
import { ImportEntry } from './ImportEntry';
import {
  googleAccountActions,
  googleActionLabel,
  googleGrantSource,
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
} from '../slack/SlackAccountRows.js';
import { connectButtonLabel, connectorCopy, connectorLabel, shouldShowHint } from '../../lib/connectorCopy.js';
import { isRetentionSource, type SettingsActions } from '../../lib/useSettingsActions.js';
import type { RetentionSource } from '../DisconnectDialog.js';
import { BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/imessageBackfill.js';
import { MAIL_BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/appleMailBackfill.js';
import { BACKFILL_WINDOW_OPTIONS as GMAIL_BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/backfillWindow.js';
import { formatRecordDate } from '../../lib/listDate.js';
import { useEffect, useId, useRef, useState } from 'react';
import { BrandTile } from './BrandTile.js';
import {
  MICROSOFT_ADMIN_APPROVAL_TEXT,
  MICROSOFT_REVOKE_URL,
  MICROSOFT_SIGN_IN_ADMIN_TEXT,
  isMicrosoftUnavailable,
} from '../../../../shared/web/microsoft.js';
import {
  microsoftAccountActions,
  microsoftActionLabel,
  type MicrosoftAccountAction,
} from '../../lib/microsoftAccountStates.js';

const DEK: Record<BrandView['id'], ReactNode> = {
  apple: (
    <>
      Brief reads Mail, Notes, Calendar, Messages and Contacts on this Mac and never writes to them. Accounts come from
      System Settings › Internet Accounts.
    </>
  ),
  google: (
    <>
      Brief reads Gmail, Calendar, Contacts and Drive. It writes only the Gmail drafts you write, sends them when you
      ask, and stars the messages you star when Google grants permission.
    </>
  ),
  microsoft: (
    <>
      Brief reads mail from your Microsoft accounts, personal and work or school. It flags in Outlook only the messages
      you star, once you allow star sync, and never moves anything.
    </>
  ),
  whatsapp: (
    <>
      Each number links as a WhatsApp linked device. Brief reads direct and group chats; it sends messages or creates
      groups only when you explicitly choose those actions in Chat.
    </>
  ),
  obsidian: (
    <>Brief reads each vault’s notes in place, checks them about once a minute while open, and never changes a file.</>
  ),
  slack: (
    <>
      Brief signs in to each workspace as you and reads the DMs, group DMs and channels you choose, at a modest pace.
      Choose Send to post text and person mentions to an existing conversation or thread. Acquisition never reacts or
      marks anything read.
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
      {brand.id !== 'apple' ? (
        <div className="settings-head__actions settings-brand__add">
          {brand.id === 'google' ? (
            <GoogleAdd actions={actions} off={off} />
          ) : brand.id === 'whatsapp' ? (
            <WhatsappAdd brand={brand} actions={actions} off={off} />
          ) : brand.id === 'obsidian' ? (
            <ObsidianAdd actions={actions} off={off} context={vaultContext} />
          ) : brand.id === 'slack' ? (
            <SlackAdd brand={brand} actions={actions} off={off} />
          ) : (
            <MicrosoftAdd brand={brand} actions={actions} off={off} />
          )}
        </div>
      ) : null}
    </section>
  );
}

/* ─── Shared parts ───────────────────────────────────────────────────── */

function Block({
  title,
  detail,
  actions,
  pending,
  page,
  children,
  testId,
  targeted = false,
  kindOf,
}: {
  /** The accounts of this block whose kind the user can set (add-account-modes D8). */
  kindOf?: { brand: BrandView['id']; groupKey: string; title: string; accountIds: readonly string[] } | undefined;
  title: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
  pending?: readonly PendingEntry[];
  page?: SettingsActions;
  children?: ReactNode;
  testId?: string;
  targeted?: boolean;
}): JSX.Element {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (targeted) section.current?.focus();
  }, [targeted]);
  return (
    <section
      ref={section}
      className="settings-account"
      data-testid={testId}
      tabIndex={targeted ? -1 : undefined}
      data-review-target={targeted || undefined}
    >
      <header className="settings-account__head">
        <div className="settings-account__who">
          <h3 className="settings-account__title">{title}</h3>
          {kindOf?.accountIds.length ? <AccountKindRow {...kindOf} /> : null}
          {detail ? <p className="settings-account__detail">{detail}</p> : null}
        </div>
        {kindOf ? (
          <div className="settings-account__actions">
            <DrilldownLink
              className="settings-account__content"
              to={`/content?scopeBrand=${kindOf.brand}&scopeAccount=${encodeURIComponent(kindOf.groupKey)}`}
            >
              View imported data
            </DrilldownLink>
          </div>
        ) : null}
      </header>
      {page ? pending?.map((p) => <PendingLine key={p.op.operationId} entry={p} actions={page} />) : null}
      {children}
      {actions ? <div className="settings-account__footer">{actions}</div> : null}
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

/**
 * Work, Personal or Both for one account (add-account-modes D8): what the sidebar's Work and Personal modes show.
 * A block of several source accounts (one Google account) has one kind: the control sets each of them.
 */
function AccountKindRow({
  brand,
  groupKey,
  title,
  accountIds,
}: {
  brand: BrandView['id'];
  groupKey: string;
  title: string;
  accountIds: readonly string[];
}): JSX.Element {
  const { kinds } = useAccountModeView();
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [groupKey]);
  const held = accountIds.map((id) => kinds.find((row) => row.accountId === id)?.kind);
  const value = held[0] && held.every((kind) => kind === held[0]) ? held[0] : null;
  return (
    <div className="settings-account__kind" data-testid="account-kind">
      <Segmented
        label={`What ${title} is for`}
        value={value ?? ''}
        activateSelected
        onChange={(kind) => {
          if (kind !== 'work' && kind !== 'personal' && kind !== 'both') return;
          setFailed(false);
          const save =
            brand === 'obsidian'
              ? chooseObsidianVaultKind(groupKey, accountIds[0]!, kind)
              : chooseAccountGroupKind(brand, groupKey, kind);
          void save.catch(() => {
            if (mounted.current) setFailed(true);
          });
        }}
        options={ACCOUNT_KINDS.map((kind) => ({ value: kind, label: ACCOUNT_KIND_LABELS[kind] }))}
      />
      {value === null && held.every((kind) => kind !== undefined) ? (
        <span className="settings-note">Mixed choices</span>
      ) : null}
      {failed ? (
        <p role="alert" className="settings-note">
          Could not save {title}. Try again.
        </p>
      ) : null}
    </div>
  );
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
 * one row (Apple Mail on This Mac) lists each account's check instead.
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
  /** False where the account's own block shows its import (Apple Mail and Notes on This Mac). */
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

/** Source-level copy that belongs to no single account: hints, revoke links, errors of a source without accounts. */
function SourceNotes({ brand, actions }: { brand: BrandView; actions: SettingsActions }): JSX.Element | null {
  if (brand.id === 'apple') return null;
  const notes = brand.statuses.flatMap((s) => {
    const copy = connectorCopy(s.id);
    const out: ReactNode[] = [];
    if (brand.id === 'google' && shouldShowHint(copy, actions.statuses) && copy.hint && s.id !== 'google-drive')
      out.push(<Note key={`hint-${s.id}`}>{copy.hint}</Note>);
    // The Microsoft body already says sign-in is unavailable or blocked; the row's same words are not a second failure.
    if (
      !s.accounts?.length &&
      s.status !== 'connected' &&
      s.error &&
      s.cleanup !== 'pending' &&
      !isMicrosoftUnavailable(s.error) &&
      s.error !== MICROSOFT_SIGN_IN_ADMIN_TEXT
    )
      out.push(
        <Failure key={`error-${s.id}`} testId={`status-note-${s.id}`}>
          {s.error}
        </Failure>,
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

function AppleBody({ brand, actions, off }: { brand: BrandView; actions: SettingsActions; off: boolean }): JSX.Element {
  const permissions = applePermissions(actions.prefs, actions.statuses);
  const lock = off || actions.retentionPending;
  return (
    <>
      {brand.blocks.map((block) => {
        const first = block.apps[0]!;
        const testId = first.account
          ? `account-${first.account.key}`
          : `retained-account-${first.source}-${first.retained!.id}`;
        return (
          <Block
            key={block.key}
            title={block.title}
            detail={block.detail}
            pending={block.pending}
            page={actions}
            testId={testId}
            kindOf={kindTarget(brand.id, block)}
          >
            {block.apps.map((entry) => {
              const { account, retained } = entry;
              const id = account?.id ?? retained?.id;
              const label = account?.label ?? retained?.label ?? block.title;
              const canConnect =
                account && (account.state === 'available' || account.state === 'disconnected-retained');
              const canDisconnect = retained
                ? retained.enabled && !retained.cleanup
                : account && ['connected', 'importing', 'interrupted'].includes(account.state);
              const canDelete = retained
                ? !retained.enabled && !retained.cleanup && retained.count > 0
                : account?.state === 'disconnected-retained' && account.count > 0;
              const retention = (mode: 'disconnect' | 'delete') => {
                if (id)
                  actions.setRetention({
                    source: entry.source as RetentionSource,
                    mode,
                    key: Date.now(),
                    accountId: id,
                    accountLabel: label,
                  });
              };
              return (
                <AppRow
                  key={`${entry.source}:${id || account?.key}`}
                  entry={entry}
                  testId={account ? `app-${entry.source}-${account.key}` : `retained-app-${entry.source}-${id}`}
                  checks={id ? checksOf(actions, entry.source, id) : undefined}
                  actions={
                    <>
                      {canConnect && (
                        <Act
                          disabled={lock}
                          onClick={() => void actions.onConnect(entry.source, account.key)}
                          testId={`connect-account-${account.key}`}
                        >
                          {account.state === 'available' ? 'Connect' : 'Reimport'}
                        </Act>
                      )}
                      {id && canDisconnect && (
                        <Act
                          disabled={lock}
                          onClick={() => retention('disconnect')}
                          testId={`disconnect-account-${account?.key ?? id}`}
                        >
                          Disconnect…
                        </Act>
                      )}
                      {id && canDelete && (
                        <Act
                          disabled={lock}
                          onClick={() => retention('delete')}
                          testId={`delete-account-${account?.key ?? id}`}
                        >
                          {entry.source === 'apple-calendar' ? 'Delete imported events' : 'Delete imported data'}
                        </Act>
                      )}
                    </>
                  }
                />
              );
            })}
          </Block>
        );
      })}
      <Block title="macOS access" testId="settings-apple-permissions">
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
      </Block>
      <Block title="This Mac" detail="Apple apps connect for the whole Mac." testId="settings-apple-mac">
        {brand.mac.map((entry) => (
          <MacRow key={entry.source} entry={entry} actions={actions} off={off} />
        ))}
      </Block>
    </>
  );
}

/** One Apple app for the whole Mac: its own state and app-wide actions. */
function MacRow({ entry, actions, off }: { entry: AppEntry; actions: SettingsActions; off: boolean }): JSX.Element {
  const s = entry.state;
  const id = s.id;
  const connected = s.status === 'connected';
  const blocked = off || !!s.pendingRetention?.length;
  const copy = connectorCopy(id);
  const buttons = connected ? (
    actions.disconnecting === id ? (
      <Act disabled onClick={() => undefined} testId={`disconnect-${id}`}>
        Disconnecting…
      </Act>
    ) : (
      <More
        label={entry.app}
        disabled={off}
        testId={`more-${id}`}
        items={[
          ...(id === 'apple-notes' || id === 'apple-contacts'
            ? [
                {
                  label: `Reimport ${connectorLabel(id)}`,
                  onSelect: () => void actions.onConnect(id),
                  testId: `reimport-${id}`,
                },
              ]
            : []),
          { label: 'Disconnect…', onSelect: () => void actions.onDisconnect(id), testId: `disconnect-${id}` },
        ]}
      />
    )
  ) : (
    <>
      {id === 'imessage' ? (
        <WindowSelect
          label="Import"
          value={actions.imessageBackfillDays}
          options={BACKFILL_WINDOW_OPTIONS}
          onChange={actions.setImessageBackfillDays}
          disabled={off}
          testId="imessage-backfill-days"
        />
      ) : null}
      {id === 'apple-mail' ? (
        <WindowSelect
          label="Import"
          value={actions.mailBackfillDays}
          options={MAIL_BACKFILL_WINDOW_OPTIONS}
          onChange={actions.setMailBackfillDays}
          disabled={off}
          testId="apple-mail-backfill-days"
        />
      ) : null}
      <Act disabled={blocked} onClick={() => void actions.onConnect(id)} testId={`connect-${id}`}>
        {connectButtonLabel(s)}
      </Act>
      {actions.connectingId === id ? (
        <Act onClick={() => void actions.onCancelConnect(id)} testId={`cancel-${id}`}>
          Cancel
        </Act>
      ) : null}
    </>
  );
  const retained =
    isRetentionSource(id) &&
    !s.pendingRetention?.length &&
    !s.accounts &&
    !s.retainedAccounts &&
    !connected &&
    (s.retainedData || s.cleanup === 'pending');
  return (
    <AppRow
      entry={entry}
      testId={`connector-${id}`}
      actions={buttons}
      checks={checksOf(actions, id)}
      imports={!s.retainedAccounts?.length}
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
          {retained ? (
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
          ) : null}
          {isRetentionSource(id) && !connected && s.error && s.cleanup !== 'pending' ? (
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
      }
    />
  );
}

/* ─── Google ─────────────────────────────────────────────────────────── */

const GOOGLE_SOURCES: readonly string[] = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'];

/**
 * Add Google account asks Google for Gmail, Calendar, Contacts and Drive in
 * one consent; the user may untick any of them there. While any Google
 * sign-in waits on the browser, Cancel ends it.
 */
function GoogleAdd({ actions, off }: { actions: SettingsActions; off: boolean }): JSX.Element {
  const signingIn =
    actions.connectingId !== null && GOOGLE_SOURCES.includes(actions.connectingId) ? actions.connectingId : null;
  return (
    <>
      <Act kind="primary" disabled={off} onClick={() => void actions.onConnect('gmail')} testId="add-google-account">
        Add Google account
      </Act>
      {signingIn ? (
        <Act onClick={() => void actions.onCancelConnect(signingIn)} testId={`cancel-${signingIn}`}>
          Cancel
        </Act>
      ) : null}
    </>
  );
}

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
  return (
    <>
      {brand.blocks.map((block) => {
        const live = block.apps.find(
          (app) => app.account?.id && ['connected', 'importing', 'interrupted'].includes(app.account.state),
        );
        const accountKey = block.apps.find((app) => app.account?.id)?.account?.key ?? block.key;
        // One Google consent for every service of this account (Grant access to all).
        const grant = googleGrantSource(
          block.apps.map((app) => ({ source: app.source as GoogleRowSource, ...app.account! })),
        );
        return (
          <Block
            key={block.key}
            title={block.title}
            detail={block.detail}
            pending={block.pending}
            page={actions}
            testId={`google-account-${accountKey}`}
            kindOf={kindTarget(brand.id, block)}
            targeted={reviewAccount === block.key || reviewAccount === accountKey}
            actions={
              grant || live ? (
                <>
                  {grant ? (
                    <Act
                      disabled={lock}
                      onClick={() => void actions.onConnect(grant, accountKey, true)}
                      testId={`grant-google-${accountKey}`}
                    >
                      Grant access to all
                    </Act>
                  ) : null}
                  {live ? (
                    <Act
                      disabled={lock}
                      onClick={() =>
                        actions.setRetention({
                          source: live.source as RetentionSource,
                          mode: 'disconnect',
                          key: Date.now(),
                          accountId: live.account!.id,
                          accountLabel: block.title,
                        })
                      }
                      testId={`disconnect-google-${accountKey}`}
                    >
                      Disconnect account…
                    </Act>
                  ) : null}
                </>
              ) : null
            }
          >
            {block.apps.map((entry) => {
              const account = entry.account!;
              const source = entry.source as GoogleRowSource;
              const run = (action: GoogleAccountAction): void => {
                if (action === 'cancel') void actions.onCancelConnect(source, account.id);
                else if (action === 'delete')
                  actions.setRetention({
                    source: source as RetentionSource,
                    mode: 'delete',
                    key: Date.now(),
                    accountId: account.id,
                    accountLabel: account.label,
                  });
                else void actions.onConnect(source, account.key);
              };
              const all = googleAccountActions(account).filter((action) => action !== 'disconnect');
              // Turning the app on (or back on) stays a button; changing an app already on goes in More.
              const inMenu = (action: GoogleAccountAction): boolean =>
                action === 'delete' || (action === 'reimport' && account.state !== 'disconnected-retained');
              // Gmail only: whether this account may send, with Enable sending when it may not (add-gmail-compose).
              const sending = gmailSending(entry);
              // Enable sending's refusal stays on the entry until sending is allowed (by it or Grant access to all).
              const notice = sending?.state === 'not-enabled' ? actions.gmailSendingNotices[account.id] : undefined;
              // Gmail star status; the account's shared permissions action handles missing access.
              const starSync = gmailStarSync(entry);
              const starNotice =
                starSync?.state === 'not-enabled' ? actions.gmailStarSyncNotices[account.id] : undefined;
              const buttons = (
                <>
                  {sending?.state === 'not-enabled' ? (
                    <Act
                      disabled={lock}
                      onClick={() => void actions.onEnableGmailSending(account.id, account.label)}
                      testId={`enable-sending-${source}-${account.key}`}
                    >
                      Enable sending
                    </Act>
                  ) : null}
                  {all
                    .filter((a) => !inMenu(a))
                    .map((action) => (
                      <Act
                        key={action}
                        disabled={lock}
                        onClick={() => run(action)}
                        testId={`${action}-${source}-${account.key}`}
                      >
                        {googleActionLabel(action)}
                      </Act>
                    ))}
                  <More
                    label={`${entry.app}, ${block.title}`}
                    disabled={lock}
                    testId={`more-${source}-${account.key}`}
                    items={all.filter(inMenu).map((action) => ({
                      label: googleActionLabel(action),
                      onSelect: () => run(action),
                      testId: `${action}-${source}-${account.key}`,
                    }))}
                  />
                </>
              );
              return (
                <AppRow
                  key={entry.source}
                  entry={entry}
                  testId={`account-${source}-${account.key}`}
                  actions={
                    all.length || sending?.state === 'not-enabled' || starSync?.state === 'not-enabled'
                      ? buttons
                      : undefined
                  }
                  checks={account.id ? checksOf(actions, source, account.id) : undefined}
                  meta={
                    source === 'google-drive' ? (
                      <p className="settings-note">
                        Names and details only. While you search, what you type is also sent to Google. Ask can read a
                        file&apos;s text when you ask about it; Brief keeps that text until the file changes or you
                        delete it from Brief.
                      </p>
                    ) : sending || starSync ? (
                      <>
                        {sending ? <Note testId={`gmail-sending-${account.key}`}>{sending.text}</Note> : null}
                        {starSync ? <Note testId={`gmail-star-sync-${account.key}`}>{starSync.text}</Note> : null}
                      </>
                    ) : undefined
                  }
                  notes={
                    account.message && (account.state === 'interrupted' || account.state === 'reconnect-needed') ? (
                      <Failure testId={`account-note-${source}-${account.key}`}>{account.message}</Failure>
                    ) : notice || starNotice ? (
                      <>
                        {notice ? <Failure testId={`gmail-sending-note-${account.key}`}>{notice}</Failure> : null}
                        {starNotice ? (
                          <Failure testId={`gmail-star-sync-note-${account.key}`}>{starNotice}</Failure>
                        ) : null}
                      </>
                    ) : null
                  }
                />
              );
            })}
          </Block>
        );
      })}
      <Block title="For new accounts" testId="settings-google-new">
        <div className="settings-permission">
          <div className="settings-app__main">
            <p className="settings-app__name">Gmail import window</p>
            <p className="settings-note">
              How far back the first import of a new account reaches. Each account keeps its own.
            </p>
          </div>
          <WindowSelect
            label="Import"
            value={actions.gmailBackfillDays}
            options={GMAIL_BACKFILL_WINDOW_OPTIONS}
            onChange={actions.setGmailBackfillDays}
            disabled={off}
            testId="gmail-backfill-days"
          />
        </div>
      </Block>
    </>
  );
}

/* ─── Microsoft ──────────────────────────────────────────────────────── */

/** This build's no-Microsoft-client text, or null: without a client nothing that needs sign-in is offered. */
function microsoftUnavailable(brand: BrandView): string | null {
  return brand.statuses.find((s) => s.id === 'outlook-mail' && isMicrosoftUnavailable(s.error))?.error ?? null;
}

/** Add Microsoft account signs in and asks for mail; while it waits on the browser, Cancel ends it. */
function MicrosoftAdd({
  brand,
  actions,
  off,
}: {
  brand: BrandView;
  actions: SettingsActions;
  off: boolean;
}): JSX.Element | null {
  if (microsoftUnavailable(brand)) return null;
  return (
    <>
      <Act kind="primary" disabled={off} onClick={() => void actions.onConnect('outlook-mail')} testId="add-microsoft">
        Add Microsoft account
      </Act>
      {actions.connectingId === 'outlook-mail' ? (
        <Act onClick={() => void actions.onCancelConnect('outlook-mail')} testId="cancel-outlook-mail">
          Cancel
        </Act>
      ) : null}
    </>
  );
}

/** How long Copy approval link reads "Link copied". */
const COPIED_MS = 3000;

/** Copy approval link: the address an administrator opens to approve Brief; Brief itself opens nothing. */
function CopyApproval({
  accountKey,
  actions,
  disabled,
  testId,
}: {
  accountKey: string | null;
  actions: SettingsActions;
  disabled: boolean;
  testId: string;
}): JSX.Element {
  const [copied, setCopied] = useState(false);
  // "Link copied" is a moment's confirmation, then the button reads as itself again; an unmount clears the timer.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Act
      disabled={disabled}
      onClick={() =>
        void actions.copyApprovalLink(accountKey).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
      testId={testId}
    >
      {copied ? 'Link copied' : 'Copy approval link'}
    </Act>
  );
}

/** Where this account's user removes Brief's access at Microsoft: its own page, else its account type's. */
function microsoftRevoke(account: Account): { revokeUrl?: string } {
  const url =
    account.settingsUrl ?? (account.microsoft ? MICROSOFT_REVOKE_URL[account.microsoft.accountType] : undefined);
  return url ? { revokeUrl: url } : {};
}

/** The states in which an account holds a sign-in or data worth disconnecting. */
const MICROSOFT_DISCONNECTABLE: ReadonlySet<Account['state']> = new Set<Account['state']>([
  'connected',
  'importing',
  'interrupted',
  'reconnect-needed',
]);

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
  const unavailable = microsoftUnavailable(brand);
  const blocked = brand.statuses.some((s) => s.id === 'outlook-mail' && s.error === MICROSOFT_SIGN_IN_ADMIN_TEXT);
  return (
    <>
      {unavailable ? <Note testId="microsoft-unavailable">{unavailable}</Note> : null}
      {blocked ? (
        <div className="settings-notes" data-testid="microsoft-sign-in-blocked">
          <Note>{MICROSOFT_SIGN_IN_ADMIN_TEXT}</Note>
          <CopyApproval accountKey={null} actions={actions} disabled={lock} testId="copy-approval-sign-in" />
        </div>
      ) : null}

      {brand.blocks.map((block) => {
        const entry = block.apps[0]!;
        const account = entry.account!;
        // Disconnect needs an imported account (a Microsoft Disconnect names one); admin approval only when it holds data.
        const disconnectable =
          account.id !== '' &&
          (MICROSOFT_DISCONNECTABLE.has(account.state) ||
            (account.state === 'admin-approval-needed' && account.count > 0));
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
        // Without a client, only what needs no sign-in stays: deleting imported mail.
        const all = microsoftAccountActions(account).filter((action) => !unavailable || action === 'delete');
        // Turning the app on (or back on) stays a button; changing an app already on goes in More.
        const inMenu = (action: MicrosoftAccountAction): boolean => action === 'reimport' || action === 'delete';
        // Whether stars sync to Outlook's flag, with Allow star sync when they do not (message-stars, D7).
        const starSync = outlookStarSync(entry);
        const starNotice = starSync?.state === 'not-enabled' ? actions.outlookStarSyncNotices[account.id] : undefined;
        const buttons = (
          <>
            {starSync?.state === 'not-enabled' ? (
              <Act
                disabled={lock}
                onClick={() => void actions.onAllowOutlookStarSync(account.id, account.label)}
                testId={`allow-star-sync-outlook-mail-${account.key}`}
              >
                Allow star sync
              </Act>
            ) : null}
            {all
              .filter((a) => !inMenu(a))
              .map((action) =>
                action === 'copy-approval' ? (
                  <CopyApproval
                    key={action}
                    accountKey={account.key}
                    actions={actions}
                    disabled={lock}
                    testId={`copy-approval-${account.key}`}
                  />
                ) : (
                  <Act
                    key={action}
                    disabled={lock}
                    onClick={() => run(action)}
                    testId={`${action}-outlook-mail-${account.key}`}
                  >
                    {microsoftActionLabel(action)}
                  </Act>
                ),
              )}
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
        return (
          <Block
            key={block.key}
            title={block.title}
            detail={block.detail}
            pending={block.pending}
            page={actions}
            testId={`microsoft-account-${account.key}`}
            kindOf={kindTarget(brand.id, block)}
            actions={
              disconnectable ? (
                <Act
                  disabled={lock}
                  onClick={() =>
                    actions.setRetention({
                      source: 'outlook-mail',
                      mode: 'disconnect',
                      key: Date.now(),
                      accountId: account.id,
                      accountLabel: block.title,
                      ...microsoftRevoke(account),
                    })
                  }
                  testId={`disconnect-microsoft-${account.key}`}
                >
                  Disconnect account…
                </Act>
              ) : null
            }
          >
            <AppRow
              entry={entry}
              testId={`account-outlook-mail-${account.key}`}
              actions={all.length || starSync?.state === 'not-enabled' ? buttons : undefined}
              checks={account.id ? checksOf(actions, 'outlook-mail', account.id) : undefined}
              meta={starSync ? <Note testId={`outlook-star-sync-${account.key}`}>{starSync.text}</Note> : undefined}
              notes={
                account.state === 'admin-approval-needed' ? (
                  <Note testId={`account-note-outlook-mail-${account.key}`}>
                    {account.message ?? MICROSOFT_ADMIN_APPROVAL_TEXT}
                  </Note>
                ) : account.message && (account.state === 'interrupted' || account.state === 'reconnect-needed') ? (
                  <Failure testId={`account-note-outlook-mail-${account.key}`}>{account.message}</Failure>
                ) : starNotice ? (
                  // Allow star sync's refusal stays on the entry until star sync is allowed.
                  <Failure testId={`outlook-star-sync-note-${account.key}`}>{starNotice}</Failure>
                ) : null
              }
            />
          </Block>
        );
      })}
      {unavailable ? null : (
        <Block title="For new accounts" testId="settings-microsoft-new">
          <div className="settings-permission">
            <div className="settings-app__main">
              <p className="settings-app__name">Outlook Mail import window</p>
              <p className="settings-note">
                How far back the first import of a new account reaches. Each account keeps its own.
              </p>
            </div>
            <WindowSelect
              label="Import"
              value={actions.outlookBackfillDays}
              options={GMAIL_BACKFILL_WINDOW_OPTIONS}
              onChange={actions.setOutlookBackfillDays}
              disabled={off}
              testId="outlook-backfill-days"
            />
          </div>
        </Block>
      )}
    </>
  );
}

/* ─── WhatsApp ───────────────────────────────────────────────────────── */

const WHATSAPP_LABEL: Record<WhatsappAccountAction, string> = {
  cancel: 'Cancel',
  relink: 'Link again',
  disconnect: 'Disconnect…',
  delete: 'Delete imported messages',
};

function WhatsappAdd({
  brand,
  actions,
  off,
}: {
  brand: BrandView;
  actions: SettingsActions;
  off: boolean;
}): JSX.Element {
  const pending = !!brand.statuses.find((s) => s.id === 'whatsapp')?.pendingRetention?.length;
  return (
    <Act
      kind="primary"
      disabled={off || pending}
      onClick={() => void actions.onConnect('whatsapp')}
      testId="add-whatsapp-account"
    >
      Add WhatsApp account
    </Act>
  );
}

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
      {brand.blocks.map((block) => {
        const entry = block.apps[0]!;
        const account = entry.account!;
        const h = actions.whatsappHistory[account.id];
        const waiting = h ? h.pending + h.unanswered : 0;
        return (
          <Block
            key={block.key}
            title={block.title}
            detail={block.detail}
            pending={block.pending}
            page={actions}
            testId={`account-whatsapp-${account.key}`}
            kindOf={kindTarget(brand.id, block)}
            actions={whatsappAccountActions(account).map((action) => (
              <Act
                key={action}
                disabled={lock}
                onClick={() => {
                  if (action === 'cancel') void actions.onCancelConnect('whatsapp', account.id);
                  else if (action === 'disconnect')
                    actions.setRetention({
                      source: 'whatsapp',
                      mode: 'disconnect',
                      key: Date.now(),
                      accountId: account.id,
                      accountLabel: account.label,
                    });
                  else if (action === 'delete')
                    actions.setRetention({
                      source: 'whatsapp',
                      mode: 'delete',
                      key: Date.now(),
                      accountId: account.id,
                      accountLabel: account.label,
                    });
                  else void actions.onConnect('whatsapp', account.key);
                }}
                testId={`${action}-whatsapp-${account.key}`}
              >
                {WHATSAPP_LABEL[action]}
              </Act>
            ))}
          >
            <AppRow
              entry={entry}
              checks={checksOf(actions, 'whatsapp', account.id)}
              meta={
                <>
                  {h && h.chats > 0 ? (
                    <p className="settings-note">
                      Older history: {h.reached + h.exhausted} of {h.chats} chats complete
                      {waiting ? `, ${waiting} waiting for your phone` : ''}
                    </p>
                  ) : null}
                  <p className="settings-note">
                    Brief downloads message attachments under 25 MB automatically. Choose Download for larger files or
                    files with an unknown size.
                  </p>
                </>
              }
              notes={
                account.message ? (
                  <Failure testId={`account-note-whatsapp-${account.key}`}>{account.message}</Failure>
                ) : null
              }
            />
          </Block>
        );
      })}
      <Block title="For new links" testId="settings-whatsapp-new">
        <div className="settings-permission">
          <div className="settings-app__main">
            <p className="settings-app__name">Import window</p>
            <p className="settings-note">{connectorCopy('whatsapp').hint}</p>
          </div>
          <WindowSelect
            label="Import"
            value={actions.whatsappBackfillDays}
            options={BACKFILL_WINDOW_OPTIONS}
            onChange={actions.setWhatsappBackfillDays}
            disabled={off}
            testId="whatsapp-backfill-days"
          />
        </div>
      </Block>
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
  return (
    <>
      {brand.blocks.map((block) => {
        const entry = block.apps[0]!;
        const account = entry.account!;
        return (
          <Block
            key={block.key}
            title={block.title}
            detail={block.detail}
            pending={block.pending}
            page={actions}
            testId={`account-obsidian-${account.label}`}
            kindOf={kindTarget(brand.id, block)}
            actions={obsidianVaultActions(account).map((action) => (
              <Act
                key={action}
                disabled={lock}
                onClick={() => {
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
                }}
                testId={`${action}-obsidian-${account.label}`}
              >
                {OBSIDIAN_LABEL[action]}
              </Act>
            ))}
          >
            <AppRow
              entry={entry}
              checks={checksOf(actions, 'obsidian', account.id)}
              meta={
                checksOf(actions, 'obsidian', account.id).rows.length ? undefined : (
                  <p className="settings-note">
                    Last check {account.lastCheck ? formatRecordDate(account.lastCheck, false) : 'not yet'}
                  </p>
                )
              }
              notes={
                <>
                  {account.message ? (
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
              }
            />
          </Block>
        );
      })}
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

function SlackAdd({ brand, actions, off }: { brand: BrandView; actions: SettingsActions; off: boolean }): JSX.Element {
  const pending = !!brand.statuses.find((s) => s.id === 'slack')?.pendingRetention?.length;
  return (
    <Act
      kind="primary"
      disabled={off || pending}
      onClick={() => void actions.onConnect('slack')}
      testId="add-slack-workspace"
    >
      Add Slack workspace
    </Act>
  );
}

/**
 * Each workspace (add-slack-source): its own import window, Choose
 * conversations…, Sign in again after a lost session, Disconnect… (keep or
 * delete), a pause by Slack's rate limit with its end, and Free up space when
 * old file copies reach 100 MB. A pause is not a failure; a lost session is.
 */
function SlackBody({ brand, actions, off }: { brand: BrandView; actions: SettingsActions; off: boolean }): JSX.Element {
  const lock = off || actions.retentionPending;
  return (
    <>
      {actions.slackNotice ? (
        <p role="status" className="settings-note" data-testid="slack-notice">
          {actions.slackNotice}
        </p>
      ) : null}
      {brand.blocks.map((block) => {
        const entry = block.apps[0]!;
        const account = entry.account!;
        const facts = account.slack;
        const live =
          account.state === 'connected' ||
          account.state === 'importing' ||
          account.state === 'interrupted' ||
          account.state === 'reconnect-needed';
        const reclaim = live || account.state === 'disconnected-retained' ? reclaimLine(facts?.reclaim ?? null) : null;
        return (
          <Block
            key={block.key}
            title={block.title}
            detail={block.detail}
            pending={block.pending}
            page={actions}
            testId={`account-slack-${account.key}`}
            kindOf={kindTarget(brand.id, block)}
            actions={slackAccountActions(account).map((action) => (
              <Act
                key={action}
                disabled={lock}
                onClick={() => {
                  if (action === 'cancel') void actions.onCancelConnect('slack', account.id);
                  else if (action === 'conversations')
                    actions.setSlackPicker({ accountId: account.id, workspace: account.label });
                  else if (action === 'disconnect')
                    actions.setRetention({
                      source: 'slack',
                      mode: 'disconnect',
                      key: Date.now(),
                      accountId: account.id,
                      accountLabel: account.label,
                    });
                  else if (action === 'delete')
                    actions.setRetention({
                      source: 'slack',
                      mode: 'delete',
                      key: Date.now(),
                      accountId: account.id,
                      accountLabel: account.label,
                    });
                  else void actions.onConnect('slack', account.key);
                }}
                testId={`${action}-slack-${account.key}`}
              >
                {SLACK_ACTION_LABEL[action]}
              </Act>
            ))}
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
                <WindowSelect
                  label="Import"
                  value={facts.windowDays}
                  options={GMAIL_BACKFILL_WINDOW_OPTIONS}
                  onChange={(days) => void actions.onSlackWindow(account.id, days)}
                  disabled={lock}
                  testId={`slack-window-${account.key}`}
                />
              </div>
            ) : null}
            <AppRow
              entry={entry}
              checks={checksOf(actions, 'slack', account.id)}
              meta={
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
              }
              notes={
                account.message ? (
                  account.state === 'reconnect-needed' ? (
                    <Failure testId={`account-note-slack-${account.key}`}>{account.message}</Failure>
                  ) : (
                    <Note testId={`account-note-slack-${account.key}`}>{account.message}</Note>
                  )
                ) : null
              }
            />
          </Block>
        );
      })}
      <Block title="For new workspaces" testId="settings-slack-new">
        <div className="settings-permission">
          <div className="settings-app__main">
            <p className="settings-app__name">Import window</p>
            <p className="settings-note">{connectorCopy('slack').hint}</p>
          </div>
          <WindowSelect
            label="Import"
            value={actions.slackBackfillDays}
            options={GMAIL_BACKFILL_WINDOW_OPTIONS}
            onChange={actions.setSlackBackfillDays}
            disabled={off}
            testId="slack-backfill-days"
          />
        </div>
        <p className="settings-note" data-testid="slack-deletions-note">
          {SLACK_DELETIONS_NOTE}
        </p>
      </Block>
    </>
  );
}
