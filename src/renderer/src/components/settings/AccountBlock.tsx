/**
 * The account block (clarify-source-connection-settings D3, docs/DESIGN.md "Account block in the connected form"):
 * every account of every source has the same form.
 *
 * - The account name and connection status together, with the kind control at the right edge.
 * - The connection Status Mark and its action stay beside the identity when space permits.
 * - The account menu holds View imported data and Disconnect… or a kept service's Delete imported data.
 * - 1 row for each app of the account, then the rows the page passes as children.
 *
 * The status line says only whether the account is connected. Each app row says only its import state and what Brief
 * holds. The words come from `lib/settingsBrands.ts`; this component holds no sentence of its own.
 */
import { AccountRetry } from '../ConnectionChecks';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus';
import { useEffect, useRef, type ReactNode } from 'react';
import './brand-account.css';
import { ACCOUNT_KIND_LABELS, ACCOUNT_KINDS, type AccountKind } from '../../../../shared/web/accountMode';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';
import { BROWSER_LAUNCHING_LABEL } from '../../../../shared/web/browserSession.js';
import {
  ACCOUNT_BLOCK_ACTION_LABELS,
  ACCOUNT_BLOCK_ACTION_NAMES,
  accountConnectionLine,
  type AccountConnection,
  type AccountConnectionAction,
} from '../../lib/settingsBrands.js';
import { StatusMark, type StatusMarkKind } from '../StatusMark.js';
import { DrilldownLink } from '../NavigationLink.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { Segmented } from '../ui/segmented.js';
import { Button } from '../ui/button.js';
import { SetAsideSheet, type SetAsideSheetProps } from './SetAsideSheet.js';

/** 1 app row of an account block: what Brief holds (`appRowText`) and the app's own actions. */
export interface AccountAppRowView {
  source: SourceKind;
  /** The app's name in its brand ("Gmail", "Calendar"). */
  name: string;
  kind: StatusMarkKind;
  label: string;
  detail: string;
  /** The app's own actions (Connect, Cancel, More). */
  actions?: ReactNode;
  /** Keep the count beside the name and the live check detail at the right edge. */
  compact?: boolean | undefined;
  /** Small lines under the detail, such as file copies or Search updates. */
  meta?: ReactNode;
  /**
   * The parts of the app that the account's runs set aside (D7). The row offers "Show the N", which opens their list.
   * `read` replaces the IPC read in stories.
   */
  setAside?: Pick<SetAsideSheetProps, 'accountId' | 'counts' | 'read' | 'compact'> | undefined;
  /** The row's test id, where a page keeps an earlier id. Default: `<block test id>-app-<source>`. */
  testId?: string | undefined;
}

export interface AccountBlockProps {
  /** The account's name: the address, workspace, number or vault. */
  title: string;
  /** The source whose words the status line uses (WhatsApp says "linked"). */
  source: SourceKind;
  testId: string;
  retryRow?: SourceSyncSnapshot | undefined;
  now: number;
  connection: AccountConnection;
  onConnectionAction?: ((action: AccountConnectionAction) => void) | undefined;
  /** The connection action runs (Check again reads the page). */
  statusBusy?: boolean | undefined;
  /** The browser sign-in for this account is starting. */
  launchingBrowser?: boolean | undefined;
  /** Work / Personal / Both, when the user can set the kind of this account. */
  kind?:
    | {
        /** The control's accessible name. */
        label: string;
        value: AccountKind | null;
        onChange(kind: AccountKind): void;
        /** A Small line under the control ("Mixed choices", a failed save). */
        note?: ReactNode;
      }
    | undefined;
  /** Where View imported data opens Content for this account. */
  contentTo?: string | undefined;
  fileOptions?: ReactNode;
  onDisconnect?: (() => void) | undefined;
  /** Delete the one kept service's imported data, when the page owns that action. */
  onDelete?: (() => void) | undefined;
  /** Source-scoped actions for accounts that contain several services. */
  menuActions?:
    | readonly {
        label: string;
        onSelect: () => void;
        testId: string;
        ariaLabel?: string;
      }[]
    | undefined;
  /** All actions wait (status not current, another action runs). */
  disabled?: boolean | undefined;
  apps?: readonly AccountAppRowView[] | undefined;
  /** Rows of the page after the app rows (Gmail sending, Slack conversations). */
  children?: ReactNode;
  /** Account controls that follow the app rows and their actions in DOM and tab order. */
  afterActions?: ReactNode;
  /** What kind of account it is, in Small, under the kind control ("Work · contoso.com", the vault's path). */
  detail?: ReactNode;
  /** The page opened for this account (a message asked to review it): the block takes focus. */
  targeted?: boolean | undefined;
  /** The test ids of the actions, where a page keeps earlier ids. */
  testIds?:
    | {
        disconnect?: string | undefined;
        delete?: string | undefined;
        statusAction?: Partial<Record<AccountConnectionAction, string>> | undefined;
      }
    | undefined;
}

export function AccountBlock({
  title,
  source,
  testId,
  now,
  retryRow,
  connection,
  onConnectionAction,
  statusBusy = false,
  launchingBrowser = false,
  kind,
  contentTo,
  fileOptions,
  onDisconnect,
  onDelete,
  menuActions = [],
  disabled = false,
  apps = [],
  children,
  afterActions,
  detail,
  targeted = false,
  testIds,
}: AccountBlockProps): JSX.Element {
  const line = accountConnectionLine(connection, source, now);
  const statusText =
    connection.state === 'connected' || connection.state === 'kept'
      ? line.text.slice(0, line.text.indexOf('.'))
      : connection.state === 'sign-in-needed'
        ? line.text.replace(/\.$/, '')
        : line.text;
  const action = connection.action;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (targeted) section.current?.focus();
  }, [targeted]);
  const singleService = apps.length === 1 ? apps[0] : undefined;
  const deleteKept = connection.state === 'kept' && onDelete;
  const keptAction =
    connection.state === 'kept' && action && line.actionLabel ? { action, label: line.actionLabel } : null;
  const disconnect = connection.state !== 'kept' && onDisconnect;
  const hasMenu = !!(contentTo || fileOptions || disconnect || deleteKept || keptAction || menuActions.length);
  const serviceActions = singleService?.actions ? (
    <div className="account-block__actions" data-testid={`${testId}-actions`}>
      {singleService.actions}
    </div>
  ) : null;
  return (
    <section
      ref={section}
      className={`settings-account account-block${apps.length === 1 ? ' account-block--single' : ''}`}
      data-connection={connection.state}
      data-testid={testId}
      tabIndex={targeted ? -1 : undefined}
      data-review-target={targeted || undefined}
    >
      <header className="settings-account__head">
        <div className="settings-account__who">
          <div className="settings-account__identity">
            {singleService && <SourceLogo source={singleService.source} size={20} />}
            <h3 className="settings-account__title">{title}</h3>
            <div className="account-block__status" data-testid={`${testId}-status`}>
              <StatusMark kind={launchingBrowser ? 'busy' : line.kind} testId={`${testId}-status-mark`}>
                {launchingBrowser
                  ? BROWSER_LAUNCHING_LABEL
                  : retryRow?.connection?.waitReason === 'busy'
                    ? 'Waiting for browser'
                    : statusText}
              </StatusMark>
              {retryRow && connection.state === 'temporarily-unavailable' && <AccountRetry row={retryRow} />}
              {connection.state !== 'kept' && action && line.actionLabel ? (
                <Button
                  type="button"
                  size="compact"
                  disabled={disabled || statusBusy || launchingBrowser || !onConnectionAction}
                  onClick={() => onConnectionAction?.(action)}
                  aria-label={ACCOUNT_BLOCK_ACTION_NAMES.status(line.actionLabel, title)}
                  data-testid={testIds?.statusAction?.[action] ?? `${testId}-status-action`}
                >
                  {line.actionLabel}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        <div className="account-block__controls">
          {hasMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="account-block__menu-trigger"
                  type="button"
                  aria-label={`Account actions for ${title}`}
                  title={`Account actions for ${title}`}
                  data-testid={`${testId}-menu`}
                >
                  <span aria-hidden="true">⋯</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="account-block__menu-content"
                aria-label={`Account actions for ${title}`}
              >
                {contentTo ? (
                  <DropdownMenuItem asChild>
                    <DrilldownLink
                      to={contentTo}
                      aria-label={ACCOUNT_BLOCK_ACTION_NAMES.content(title)}
                      data-testid={`${testId}-content`}
                    >
                      {ACCOUNT_BLOCK_ACTION_LABELS.content}
                    </DrilldownLink>
                  </DropdownMenuItem>
                ) : null}
                {fileOptions}
                {keptAction ? (
                  <DropdownMenuItem
                    disabled={disabled || statusBusy || launchingBrowser || !onConnectionAction}
                    onSelect={() => onConnectionAction?.(keptAction.action)}
                    aria-label={ACCOUNT_BLOCK_ACTION_NAMES.status(keptAction.label, title)}
                    data-testid={testIds?.statusAction?.[keptAction.action] ?? `${testId}-status-action`}
                  >
                    {keptAction.label}
                  </DropdownMenuItem>
                ) : null}
                {disconnect ? (
                  <DropdownMenuItem
                    disabled={disabled}
                    onSelect={disconnect}
                    aria-label={ACCOUNT_BLOCK_ACTION_NAMES.disconnect(title)}
                    data-testid={testIds?.disconnect ?? `${testId}-disconnect`}
                  >
                    {ACCOUNT_BLOCK_ACTION_LABELS.disconnect}
                  </DropdownMenuItem>
                ) : null}
                {menuActions.map((item) => (
                  <DropdownMenuItem
                    key={item.testId}
                    disabled={disabled}
                    onSelect={item.onSelect}
                    aria-label={item.ariaLabel ?? `${item.label} for ${title}`}
                    data-testid={item.testId}
                  >
                    {item.label}
                  </DropdownMenuItem>
                ))}
                {deleteKept ? (
                  <DropdownMenuItem
                    disabled={disabled}
                    onSelect={deleteKept}
                    aria-label={`Delete imported data of ${title}`}
                    data-testid={testIds?.delete ?? `${testId}-delete`}
                  >
                    Delete imported data
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {kind ? (
            <div className="settings-account__kind" data-testid={`${testId}-kind`}>
              <Segmented
                label={kind.label}
                value={kind.value ?? ''}
                activateSelected
                onChange={(value) => {
                  if (value !== '') kind.onChange(value);
                }}
                options={ACCOUNT_KINDS.map((value) => ({ value, label: ACCOUNT_KIND_LABELS[value] }))}
              />
              {kind.note}
            </div>
          ) : null}
        </div>
      </header>
      <div className="account-block__apps" data-testid={`${testId}-apps`}>
        {detail && !singleService ? <p className="settings-account__detail">{detail}</p> : null}
        {apps.map((app) => (
          <AccountAppRow
            key={app.source}
            app={app}
            unified={app === singleService}
            accountDetail={app === singleService ? detail : undefined}
            testId={app.testId ?? `${testId}-app-${app.source}`}
          />
        ))}
        {children}
      </div>
      {serviceActions}
      {afterActions}
    </section>
  );
}

/** 1 app of the account (the shipped Settings app row): logo, name, what Brief holds, its detail and actions. */
export function AccountAppRow({
  app,
  testId,
  unified = false,
  accountDetail,
}: {
  app: AccountAppRowView;
  testId: string;
  unified?: boolean;
  accountDetail?: ReactNode | undefined;
}): JSX.Element {
  const inlineReview = !unified && app.setAside?.compact;
  return (
    <div className={`settings-app${app.compact ? ' settings-app--compact' : ''}`} data-testid={testId}>
      {!unified && <SourceLogo source={app.source} size={20} className="settings-app__logo" />}
      <div className="settings-app__main">
        <div className="settings-app__summary">
          <p className="settings-app__name">{app.name}</p>
          <StatusMark kind={app.kind} testId={`${testId}-status`}>
            {app.label}
          </StatusMark>
        </div>
        {inlineReview ? app.actions : null}
        {app.detail ? (
          <p className="settings-note" data-testid={`${testId}-detail`}>
            {app.detail}
          </p>
        ) : null}
        {accountDetail ? <p className="settings-account__detail">{accountDetail}</p> : null}
        {app.meta ? <div className="settings-app__meta">{app.meta}</div> : null}
      </div>
      {(!unified && app.actions) || app.setAside ? (
        <div className="settings-app__actions">
          {app.setAside ? (
            <SetAsideSheet
              compact={!!inlineReview}
              source={app.source}
              appName={app.name}
              accountId={app.setAside.accountId}
              counts={app.setAside.counts}
              read={app.setAside.read}
              testId={`${testId}-set-aside`}
            />
          ) : null}
          {!unified && !inlineReview && app.actions}
        </div>
      ) : null}
    </div>
  );
}
