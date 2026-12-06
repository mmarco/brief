/**
 * FdaRequestModal — the shared "grant Full Disk Access" flow for every
 * FDA-gated connector (Apple Notes, future iMessage and Mail).
 *
 * Different from ExplainerModal in three ways:
 *   1. macOS has no programmatic FDA prompt — the user MUST go to
 *      System Settings, drag Brief in, and toggle. We give them the
 *      deep-link and step-by-step instructions.
 *   2. FDA grants take effect at process launch only. After the user
 *      toggles the switch, Brief needs to relaunch. The modal exposes
 *      a "Restart Brief" button that sets fda_check_pending and calls
 *      app.relaunch() + app.quit() via main IPC.
 *   3. The modal is shared across connectors. Same FDA flow whether
 *      the user clicked Connect on Notes, iMessage (Inc 9), or Mail
 *      (Inc 11+) — one grant covers all three.
 *
 * Logging: every state transition writes a `[FDA]`-prefixed
 * console.log so dev-mode troubleshooting is greppable in DevTools.
 */

import { Button } from './ui/button.js';
import { useEffect, useRef } from 'react';

interface FdaRequestModalProps {
  /**
   * Which connector triggered this — used only for the heading copy
   * ("Required for Apple Notes" vs "Required for iMessage"). The
   * actual flow is identical.
   */
  triggeringConnector: 'apple-notes' | 'apple-mail' | 'imessage';
  /** Absolute path to the bundled .app so the user can find it in System Settings. */
  appBundlePath?: string;
  onOpenSettings: () => void;
  onRestart: () => void;
  onCancel: () => void;
}

const CONNECTOR_LABEL: Record<FdaRequestModalProps['triggeringConnector'], string> = {
  'apple-notes': 'Apple Notes',
  'apple-mail': 'Apple Mail',
  imessage: 'iMessage',
};

export function FdaRequestModal({
  triggeringConnector,
  appBundlePath,
  onOpenSettings,
  onRestart,
  onCancel,
}: FdaRequestModalProps): JSX.Element {
  const primaryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    console.log('[FDA] FdaRequestModal mounted (triggered by ' + triggeringConnector + ')');
    primaryRef.current?.focus();
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') onCancel();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      console.log('[FDA] FdaRequestModal unmounted');
    };
  }, [onCancel, triggeringConnector]);

  return (
    <div className="explainer-modal__backdrop" role="presentation" onClick={onCancel} data-testid="fda-backdrop">
      <div
        className="explainer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fda-title"
        onClick={(e) => e.stopPropagation()}
        data-testid="fda-request-modal"
      >
        <h2 id="fda-title" className="explainer-modal__title">
          Grant Full Disk Access
        </h2>
        <p className="explainer-modal__body">
          {CONNECTOR_LABEL[triggeringConnector]} stores its data inside macOS's protected Library, so Brief needs Full
          Disk Access to read it. The same grant unlocks Apple Notes, iMessage, and Apple Mail — you only do this once.
        </p>
        <ol className="explainer-modal__steps">
          <li>
            Click <strong>Open System Settings</strong> below.
          </li>
          <li>
            Find <strong>Brief (Dev)</strong> in the Full Disk Access list and toggle it on. If it's not there, click{' '}
            <strong>+</strong> and navigate to:
            {appBundlePath ? (
              <code className="explainer-modal__path">{appBundlePath}</code>
            ) : (
              <em> the Brief application bundle.</em>
            )}
          </li>
          <li>
            Come back to Brief and click <strong>Restart Brief</strong> below. Brief will relaunch and detect the new
            permission.
          </li>
        </ol>
        <p className="explainer-modal__body">
          We only read; we never modify or delete anything. Data stays on your Mac.
        </p>
        <div className="explainer-modal__actions">
          <Button type="button" onClick={onCancel} variant="secondary" className="explainer-modal__secondary">
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => {
              console.log('[FDA] user clicked Open System Settings');
              onOpenSettings();
            }}
            variant="secondary"
            className="explainer-modal__secondary"
          >
            Open System Settings
          </Button>
          <Button
            type="button"
            ref={primaryRef}
            onClick={() => {
              console.log('[FDA] user clicked Restart Brief');
              onRestart();
            }}
            variant="default"
            className="explainer-modal__primary"
            data-testid="fda-restart"
          >
            Restart Brief
          </Button>
        </div>
      </div>
    </div>
  );
}
