/** Source status and disclosure for the Inbox Sources popover. */
import { brief } from '../../lib/brief';
import type { WhatsappHistory } from '../../../../shared/web/sourceStatusMetadata';
import { ConnectionChecks } from '../ConnectionChecks';
import { connectionSummary } from '../../lib/connectionSummary';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RootLink as Link } from '../NavigationLink.js';
import type { SourceSyncSnapshot, SyncDisplayStatus, SyncSource } from '../../../../shared/web/sourceSyncStatus';
import { brandOfSource } from '../../../../shared/web/sourceBrands';
import { relativeTime } from '../../lib/relativeTime';
import type { StatusMarkKind } from '../StatusMark';
import { freshnessParts } from '../SourceFreshness';
import { DESCRIPTOR_PERMISSIONS } from '../../../../shared/web/sourceDescriptors';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../ui/popover';
import { RepairSignIns, type RepairSignInsProps } from '../settings/RepairSignIns';

const OPEN_DELAY_MS = 400;
const CLOSE_DELAY_MS = 200;
/** Relative times move on while the page sits open. */
const TICK_MS = 30_000;

export const PERMISSION: Partial<Record<SyncSource, string>> = DESCRIPTOR_PERMISSIONS;
const FAILED: Partial<Record<SyncDisplayStatus, string>> = {
  'reconnect-required': 'Reconnect needed',
  unavailable: 'Source unavailable',
  'permission-required': 'Needs permission',
};

export interface CheckSummary {
  kind: StatusMarkKind;
  label: string;
}

function isProblem(row: SourceSyncSnapshot): boolean {
  return row.enabled && FAILED[row.status] !== undefined;
}

/** The one line the top bar shows: the worst state, else the oldest check. */
export function checkSummary(
  rows: readonly SourceSyncSnapshot[],
  stale: boolean,
  now: number,
  loaded = true,
): CheckSummary {
  if (!loaded) return { kind: 'off', label: 'Reading status…' };
  if (stale) return { kind: 'off', label: 'Status unavailable' };
  const live = rows.filter((row) => row.enabled && row.status !== 'disconnected');
  if (live.length === 0) return { kind: 'off', label: rows.length ? 'Disconnected' : 'No sources connected' };
  if (live.some((row) => row.connection)) {
    const { kind, label } = connectionSummary(live, now, stale);
    return { kind, label };
  }
  const problems = live.filter(isProblem);
  if (problems.length > 1) return { kind: 'err', label: `${problems.length} sources need attention` };
  const [problem] = problems;
  if (problem) {
    const permission = PERMISSION[problem.source];
    return problem.status === 'permission-required'
      ? { kind: 'need', label: permission ? `Needs ${permission}` : 'Needs permission' }
      : { kind: 'err', label: FAILED[problem.status] ?? 'Needs attention' };
  }
  if (live.some((row) => row.status === 'checking' || row.status === 'queued'))
    return { kind: 'busy', label: 'Checking now' };
  if (live.some((row) => row.status === 'waiting-to-retry')) return { kind: 'busy', label: 'Waiting to retry' };
  if (live.some((row) => row.lastSuccessAt === null)) return { kind: 'busy', label: 'Waiting for first check' };
  const oldest = Math.min(...live.map((row) => row.lastSuccessAt ?? now));
  const ago = relativeTime(oldest, now);
  return { kind: 'on', label: ago === 'just now' ? 'Checked just now' : `Checked ${ago} ago` };
}

function rowKind(row: SourceSyncSnapshot, stale: boolean): StatusMarkKind {
  if (stale || !row.enabled || row.status === 'disconnected') return 'off';
  if (row.connection) return connectionSummary([row], 0, stale).kind;
  if (row.status === 'permission-required') return 'need';
  if (isProblem(row)) return 'err';
  if (row.status === 'idle' && row.lastSuccessAt !== null) return 'on';
  return 'busy';
}

/** Settings opens on the brand that needs the user, else on the list of brands. */
export function checkSettingsHref(rows: readonly SourceSyncSnapshot[]): string {
  const account = rows.find(isProblem) ?? rows.find((row) => !row.enabled || row.status === 'disconnected');
  const brand = account ? brandOfSource(account.source) : null;
  return brand ? `/settings/${brand}` : '/settings';
}

export interface SourcesMenuProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

export function CheckStatus({
  rows,
  accounts,
  stale,
  loaded = true,
  choiceLabel,
  narrowedLabel,
  children,
  onRefresh,
  now,
  repair,
}: {
  rows: readonly SourceSyncSnapshot[];
  accounts: readonly string[];
  stale: boolean;
  /** False until the first status read settles. */
  loaded?: boolean | undefined;
  choiceLabel: string;
  narrowedLabel: string | null;
  children(controls: {
    close(): void;
    dismissForNavigation(): void;
    status(accountId: string): ReactNode;
    providerStatus(accountIds: readonly string[]): CheckSummary;
    menuContainer: HTMLElement | null;
    menuProps(key: string): SourcesMenuProps;
  }): ReactNode;
  onRefresh(): void;
  now?: number | undefined;
  /**
   * Repair sign-ins (add-browser-session-sources D17): this popover is where Brief reports source problems, so it
   * offers the same action as Settings while an account needs sign-in.
   */
  repair?: RepairSignInsProps | undefined;
}): JSX.Element {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (now !== undefined) return;
    const timer = window.setInterval(() => setTick(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [now]);
  const at = now ?? Math.max(tick, Date.now());
  const summaryFor = (snapshots: readonly SourceSyncSnapshot[], expected: number): CheckSummary => {
    const health = checkSummary(snapshots, stale, at, loaded);
    if (loaded && !stale && snapshots.length < expected && health.kind !== 'err' && health.kind !== 'need') {
      return { kind: 'off', label: 'Some status unavailable' };
    }
    return health;
  };
  const summary = summaryFor(rows, accounts.length);
  const needsAttention = summary.kind === 'err' || summary.kind === 'need';

  const [open, setOpen] = useState(false);
  const [coverage, setCoverage] = useState<WhatsappHistory>({});
  const whatsapp = rows.find((r) => r.source === 'whatsapp' && r.enabled);
  useEffect(() => {
    if (!open || !whatsapp || stale) return;
    let active = true;
    void brief()
      .getWhatsappHistory()
      .then(
        (h) => {
          if (active) setCoverage(h);
        },
        () => {
          if (active) setCoverage({});
        },
      );
    return () => {
      active = false;
    };
  }, [open, whatsapp?.accountId, whatsapp?.lastSuccessAt, stale]);
  const [menuContainer, setMenuContainer] = useState<HTMLDivElement | null>(null);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const hovered = useRef(false);
  const skipReturnFocus = useRef(false);
  const timer = useRef<number | null>(null);
  const clear = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const hoverOpen = (): void => {
    clear();
    if (open) return;
    timer.current = window.setTimeout(() => {
      hovered.current = true;
      setOpen(true);
    }, OPEN_DELAY_MS);
  };
  const hoverClose = (): void => {
    clear();
    // A card opened by click or keyboard stays until it is dismissed.
    if (!hovered.current) return;
    timer.current = window.setTimeout(() => {
      hovered.current = false;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  };
  const onOpenChange = (next: boolean): void => {
    clear();
    hovered.current = false;
    if (!next) setActiveMenu(null);
    setOpen(next);
  };

  const status = (accountId: string): ReactNode => {
    const row = rows.find((value) => value.accountId === accountId);
    const history = !stale && whatsapp?.accountId === accountId ? coverage[accountId] : undefined;
    const kind = row ? rowKind(row, stale) : 'off';
    const parts = row && loaded && !stale ? freshnessParts(row, at, false) : null;
    const label = !loaded
      ? 'Reading status…'
      : stale || !row
        ? 'Status unavailable'
        : checkSummary([row], false, at).label;
    return (
      <span className="inbox-sources__status" data-kind={kind} data-testid={`freshness-${accountId}`}>
        <span>{row?.connection && parts && row.connection.phase === 'verified' ? parts.checked : label}</span>
        {history && history.chats > history.reached + history.exhausted ? (
          <span className="inbox-sources__status-detail">History incomplete · Retrying automatically</span>
        ) : null}
        {parts?.detail ? (
          <span
            className={
              row?.connection ? 'inbox-sources__status-detail' : 'brief-visually-hidden inbox-sources__status-detail'
            }
          >
            {parts.detail}
          </span>
        ) : null}
      </span>
    );
  };
  const providerStatus = (accountIds: readonly string[]): CheckSummary =>
    summaryFor(
      rows.filter((row) => accountIds.includes(row.accountId)),
      accountIds.length,
    );
  const recovery =
    loaded &&
    !stale &&
    (needsAttention ||
      !rows.length ||
      rows.some((row) => isProblem(row) || !row.enabled || row.status === 'disconnected'));
  const menuProps = (key: string): SourcesMenuProps => ({
    open: activeMenu === key,
    onOpenChange: (next) => setActiveMenu((current) => (next ? key : current === key ? null : current)),
  });
  const pin = () => {
    if (!hovered.current) return;
    clear();
    hovered.current = false;
  };
  const close = () => onOpenChange(false);
  const dismissForNavigation = () => {
    skipReturnFocus.current = true;
    close();
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <span
          className="inbox-sources"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') hoverOpen();
          }}
          onPointerLeave={hoverClose}
        >
          <PopoverTrigger asChild>
            <Button
              variant="secondary"
              size="compact"
              className={`inbox-sources__trigger brief-inbox__filter${narrowedLabel ? ' brief-inbox__filter--active' : ''}`}
              data-testid="inbox-sources"
              data-status={summary.kind}
              aria-label={`Sources: ${choiceLabel}. ${summary.label}`}
              title={choiceLabel}
              onClick={(event) => {
                if (open && hovered.current) {
                  event.preventDefault();
                  pin();
                }
              }}
            >
              {needsAttention ? (
                <span className="inbox-check__warning" data-testid="inbox-check-warning" aria-hidden="true">
                  <Icon name="warning" size={16} />
                </span>
              ) : null}
              <span className="brief-inbox__source-text">{narrowedLabel ?? 'All sources'}</span>
              <Icon name="expand_more" size={16} />
            </Button>
          </PopoverTrigger>
          <span className="brief-visually-hidden" role="status">
            {needsAttention ? `Inbox sources: ${summary.label}` : ''}
          </span>
        </span>
      </PopoverAnchor>
      <PopoverContent
        align="center"
        sideOffset={9}
        className="inbox-sources__panel"
        data-testid="inbox-check-card"
        aria-label="Inbox sources"
        onPointerEnter={() => {
          if (hovered.current) clear();
        }}
        onPointerLeave={hoverClose}
        onPointerDownCapture={pin}
        onFocusCapture={pin}
        onOpenAutoFocus={(event) => {
          if (hovered.current) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          // A nested menu can become visible before Radix registers its layer.
          // If Sources receives that Escape, dismiss the nested menu only.
          if (!activeMenu) return;
          event.preventDefault();
          setActiveMenu(null);
        }}
        onCloseAutoFocus={(event) => {
          if (skipReturnFocus.current) event.preventDefault();
          skipReturnFocus.current = false;
        }}
      >
        <div className="inbox-sources__body">
          {rows.some((row) => row.connection) && (
            <ConnectionChecks rows={rows} stale={stale || rows.length < accounts.length} scoped />
          )}
          {children({ close, dismissForNavigation, status, providerStatus, menuContainer, menuProps })}
        </div>
        {repair && (repair.candidates.length > 0 || repair.progress) ? (
          <div className="inbox-sources__body" data-testid="inbox-repair-sign-ins">
            <RepairSignIns {...repair} />
          </div>
        ) : null}
        <div className="inbox-sources__footer">
          {recovery ? (
            <Link className="inbox-check__settings" to={checkSettingsHref(rows)} onClick={dismissForNavigation}>
              Open Settings
            </Link>
          ) : null}
          <Button
            variant="ghost"
            size="compact"
            className="inbox-sources__refresh"
            data-testid="inbox-refresh"
            onClick={() => {
              close();
              onRefresh();
            }}
          >
            <Icon name="refresh" size={16} />
            Refresh Inbox
          </Button>
        </div>
        <div ref={setMenuContainer} />
      </PopoverContent>
    </Popover>
  );
}
