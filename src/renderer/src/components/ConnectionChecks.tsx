import { useEffect, useState } from 'react';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { brief } from '../lib/brief';
import { connectionSummary, retryLabel } from '../lib/connectionSummary';
import { Icon } from './ui/Icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { Button, IconButton } from './ui/button';
import { StatusMark } from './StatusMark';
import './connection-checks.css';

function CheckButton({
  accountId,
  disabled = false,
  hint,
  checking,
}: {
  accountId?: string;
  disabled?: boolean;
  hint?: string;
  checking?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function check() {
    setFailed(false);
    setBusy(true);
    try {
      await brief().checkConnections(accountId ? { accountId } : {});
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {accountId ? (
        <Button size="compact" variant="ghost" disabled={busy} onClick={() => void check()}>
          Check now
        </Button>
      ) : (
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <IconButton
                size="small"
                label="Check all connections"
                aria-disabled={checking || busy}
                disabled={disabled}
                onClick={() => {
                  if (!busy && !checking) void check();
                }}
              >
                <Icon name="refresh" size={16} />
              </IconButton>
            </TooltipTrigger>
            <TooltipContent side="bottom" collisionPadding={8}>
              Check all connections without starting a sync. {hint}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      {failed && <span role="status">Could not start the check. Try again.</span>}
    </>
  );
}

function checkHint(rows: readonly SourceSyncSnapshot[], status: ReturnType<typeof connectionSummary>, stale: boolean) {
  if (stale) return 'The last status update failed.';
  if (status.checking) return 'At startup, Brief checks connections for up to 10 seconds before syncing.';
  if (rows.some((row) => row.connection?.waitReason === 'busy'))
    return 'When the browser is busy, Brief retries after 15 seconds.';
  if (rows.some((row) => row.connection?.phase === 'waiting'))
    return 'Brief retries after 1 minute, then 5 minutes, then every 15 minutes.';
  if (status.delayed)
    return 'Sync retries start at 30 seconds and double up to 30 minutes. Providers can ask Brief to wait longer.';
  return status.confirmed === status.total ? 'Brief rechecks idle sign-ins after 30 minutes.' : '';
}

export function ConnectionChecks({
  rows,
  stale,
  scoped = false,
}: {
  rows: readonly SourceSyncSnapshot[];
  stale: boolean;
  scoped?: boolean;
}) {
  const status = connectionSummary(rows, Date.now(), stale);
  const empty = !status.total && !stale;
  return (
    <div className="connection-checks" data-testid="connection-checks">
      <div role="status" aria-atomic="true">
        <StatusMark kind={status.kind}>
          {scoped ? 'In this view · ' : ''}
          {status.label}
        </StatusMark>
      </div>
      <CheckButton disabled={empty} checking={status.checking && !stale} hint={checkHint(rows, status, stale)} />
      {status.checking && !stale && (
        <progress aria-label="Confirmed connections" max={status.total} value={status.confirmed} />
      )}
    </div>
  );
}

export function AccountRetry({ row }: { row: SourceSyncSnapshot }) {
  const [now, setNow] = useState(Date.now);
  const retryAt = row.connection?.retryAt ?? null;
  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= retryAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);
  if (row.connection?.phase === 'offline') return <span>Offline · Checks resume when you reconnect</span>;
  return (
    <>
      <span>{retryLabel(retryAt, now)}</span>
      <CheckButton accountId={row.accountId} />
    </>
  );
}
