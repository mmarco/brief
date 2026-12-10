/**
 * The upgrade notice of the browser session (add-browser-session-sources D9, D17). It says which Apple sources lose the
 * records and accounts that Brief read on this Mac, before Brief removes them, and how many accounts sign in again,
 * with Repair sign-ins for all of them. Main removes nothing until Settings showed this notice
 * (`browserUpgradeNoticeShown`). The notice stays until the user dismisses it.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../ui/button.js';
import { brief } from '../../lib/brief.js';
import { useConnectorStatusChanged } from '../../lib/useConnectorStatusChanged.js';
import { RepairSignIns, type RepairSignInsProps } from './RepairSignIns.js';
import { appleUpgradeNoticeLines, type BrowserUpgradeNotice as Notice } from '../../../../shared/web/browserSession.js';

export interface BrowserUpgradeNoticeProps {
  notice: Notice;
  onDismiss(): void;
  /** Repair sign-ins for the accounts that sign in again (task 3.14). */
  repair?: RepairSignInsProps | undefined;
}

export function BrowserUpgradeNotice({ notice, onDismiss, repair }: BrowserUpgradeNoticeProps): JSX.Element | null {
  const lines = appleUpgradeNoticeLines(notice.appleSources);
  if (notice.signInAgain > 0)
    lines.push(
      `${notice.signInAgain} ${notice.signInAgain === 1 ? 'account needs' : 'accounts need'} you to sign in again. Their imported records stay.`,
    );
  if (lines.length === 0) return null;
  return (
    <section className="settings-banner" aria-labelledby="browser-upgrade-title" data-testid="browser-upgrade-notice">
      <div>
        <p id="browser-upgrade-title" className="settings-app__name">
          Brief now signs in through Chrome
        </p>
        {lines.map((line) => (
          <p key={line} className="settings-note">
            {line}
          </p>
        ))}
        {notice.signInAgain > 0 && repair ? <RepairSignIns {...repair} /> : null}
      </div>
      <Button type="button" variant="secondary" size="compact" onClick={onDismiss}>
        Dismiss
      </Button>
    </section>
  );
}

/** Settings' slot: reads the notice from main, records that it showed, and keeps it until the user dismisses it. */
export function BrowserUpgradeNoticeSlot({ repair }: { repair?: RepairSignInsProps }): JSX.Element | null {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const read = useCallback(() => {
    void Promise.resolve()
      .then(() => brief().browserUpgradeNotice())
      .then((next) =>
        setNotice((shown) => {
          // Once shown, main reports no Apple removal; the one on screen stays until the user dismisses it.
          const appleSources = next?.appleSources.length ? next.appleSources : (shown?.appleSources ?? []);
          const signInAgain = next?.signInAgain ?? 0;
          return appleSources.length > 0 || signInAgain > 0 ? { appleSources, signInAgain } : null;
        }),
      )
      .catch(() => undefined);
  }, []);
  useEffect(read, [read]);
  useConnectorStatusChanged(read);
  const visible = !dismissed && !!notice;
  const apple = visible && notice.appleSources.length > 0;
  useEffect(() => {
    if (apple)
      void Promise.resolve()
        .then(() => brief().browserUpgradeNoticeShown())
        .catch(() => undefined);
  }, [apple]);
  return visible && notice ? (
    <BrowserUpgradeNotice notice={notice} onDismiss={() => setDismissed(true)} repair={repair} />
  ) : null;
}
