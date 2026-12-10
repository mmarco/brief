/**
 * The account block (clarify-source-connection-settings D3, docs/DESIGN.md "Account block in the connected form"):
 * every account of every source has the same form.
 *
 * - The account name, with the Work / Personal / Both control 4px under it.
 * - 1 connection status line: a Status Mark with its 1 action on the same line.
 * - The labelled actions View imported data and Disconnect….
 * - 1 row for each app of the account, then the rows the page passes as children.
 *
 * The status line says only whether the account is connected. Each app row says only its import state and what Brief
 * holds. The words come from `lib/settingsBrands.ts`; this component holds no sentence of its own.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import './brand-account.css';
import { ACCOUNT_KIND_LABELS, ACCOUNT_KINDS, type AccountKind } from '../../../../shared/web/accountMode';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';
import {
  ACCOUNT_BLOCK_ACTION_LABELS,
  ACCOUNT_BLOCK_ACTION_NAMES,
  accountConnectionLine,
  type AccountConnection,
  type AccountConnectionAction,
} from '../../lib/settingsBrands.js';
import { StatusMark, type StatusMarkKind } from '../StatusMark.js';
import { DrilldownLink } from '../NavigationLink.js';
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
  /** Small lines under the detail, such as file copies or Search updates. */
  meta?: ReactNode;
  /**
   * The parts of the app that the account's runs set aside (D7). The row offers "Show the N", which opens their list.
   * `read` replaces the IPC read in stories.
   */
  setAside?: Pick<SetAsideSheetProps, 'accountId' | 'counts' | 'read'> | undefined;
  /** The row's test id, where a page keeps an earlier id. Default: `<block test id>-app-<source>`. */
  testId?: string | undefined;
}

export interface AccountBlockProps {
  /** The account's name: the address, workspace, number or vault. */
  title: string;
  /** The source whose words the status line uses (WhatsApp says "linked"). */
  source: SourceKind;
  testId: string;
  now: number;
  connection: AccountConnection;
  onConnectionAction?: ((action: AccountConnectionAction) => void) | undefined;
  /** The connection action runs (Check again reads the page). */
  statusBusy?: boolean | undefined;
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
  onDisconnect?: (() => void) | undefined;
  /** All actions wait (status not current, another action runs). */
  disabled?: boolean | undefined;
  apps?: readonly AccountAppRowView[] | undefined;
  /** Rows of the page after the app rows (Gmail sending, Slack conversations). */
  children?: ReactNode;
  /** What kind of account it is, in Small, under the kind control ("Work · contoso.com", the vault's path). */
  detail?: ReactNode;
  /** The page opened for this account (a message asked to review it): the block takes focus. */
  targeted?: boolean | undefined;
  /** The test ids of the actions, where a page keeps earlier ids. */
  testIds?:
    | {
        disconnect?: string | undefined;
        statusAction?: Partial<Record<AccountConnectionAction, string>> | undefined;
      }
    | undefined;
}

export function AccountBlock({
  title,
  source,
  testId,
  now,
  connection,
  onConnectionAction,
  statusBusy = false,
  kind,
  contentTo,
  onDisconnect,
  disabled = false,
  apps = [],
  children,
  detail,
  targeted = false,
  testIds,
}: AccountBlockProps): JSX.Element {
  const line = accountConnectionLine(connection, source, now);
  const action = connection.action;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (targeted) section.current?.focus();
  }, [targeted]);
  return (
    <section
      ref={section}
      className="settings-account account-block"
      data-testid={testId}
      tabIndex={targeted ? -1 : undefined}
      data-review-target={targeted || undefined}
    >
      <header className="settings-account__head">
        <div className="settings-account__who">
          <h3 className="settings-account__title">{title}</h3>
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
          {detail ? <p className="settings-account__detail">{detail}</p> : null}
        </div>
      </header>
      <div className="account-block__status" data-testid={`${testId}-status`}>
        <StatusMark kind={line.kind} testId={`${testId}-status-mark`}>
          {line.text}
        </StatusMark>
        {action && line.actionLabel ? (
          <Button
            type="button"
            // The action that repairs the account is Primary; the labelled actions of the block are Secondary.
            size="compact"
            disabled={disabled || statusBusy || !onConnectionAction}
            onClick={() => onConnectionAction?.(action)}
            aria-label={ACCOUNT_BLOCK_ACTION_NAMES.status(line.actionLabel, title)}
            data-testid={testIds?.statusAction?.[action] ?? `${testId}-status-action`}
          >
            {line.actionLabel}
          </Button>
        ) : null}
      </div>
      {contentTo || onDisconnect ? (
        <div className="account-block__actions" data-testid={`${testId}-actions`}>
          {contentTo ? (
            <Button asChild variant="secondary" size="compact">
              <DrilldownLink
                to={contentTo}
                aria-label={ACCOUNT_BLOCK_ACTION_NAMES.content(title)}
                data-testid={`${testId}-content`}
              >
                {ACCOUNT_BLOCK_ACTION_LABELS.content}
              </DrilldownLink>
            </Button>
          ) : null}
          {onDisconnect ? (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={disabled}
              onClick={onDisconnect}
              aria-label={ACCOUNT_BLOCK_ACTION_NAMES.disconnect(title)}
              data-testid={testIds?.disconnect ?? `${testId}-disconnect`}
            >
              {ACCOUNT_BLOCK_ACTION_LABELS.disconnect}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="account-block__apps" data-testid={`${testId}-apps`}>
        {apps.map((app) => (
          <AccountAppRow key={app.source} app={app} testId={app.testId ?? `${testId}-app-${app.source}`} />
        ))}
        {children}
      </div>
    </section>
  );
}

/** 1 app of the account (the shipped Settings app row): logo, name, what Brief holds, its detail and actions. */
export function AccountAppRow({ app, testId }: { app: AccountAppRowView; testId: string }): JSX.Element {
  return (
    <div className="settings-app" data-testid={testId}>
      <SourceLogo source={app.source} size={20} className="settings-app__logo" />
      <div className="settings-app__main">
        <p className="settings-app__name">{app.name}</p>
        <StatusMark kind={app.kind} testId={`${testId}-status`}>
          {app.label}
        </StatusMark>
        {app.detail ? (
          <p className="settings-note" data-testid={`${testId}-detail`}>
            {app.detail}
          </p>
        ) : null}
        {app.meta ? <div className="settings-app__meta">{app.meta}</div> : null}
      </div>
      {app.actions || app.setAside ? (
        <div className="settings-app__actions">
          {app.setAside ? (
            <SetAsideSheet
              source={app.source}
              appName={app.name}
              accountId={app.setAside.accountId}
              counts={app.setAside.counts}
              read={app.setAside.read}
              testId={`${testId}-set-aside`}
            />
          ) : null}
          {app.actions}
        </div>
      ) : null}
    </div>
  );
}
