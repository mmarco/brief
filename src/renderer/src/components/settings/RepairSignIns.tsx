/**
 * Repair sign-ins (add-browser-session-sources D17, clarify-source-connection-settings task 6.2): 1 action with the
 * count of the accounts that show "Sign-in needed" or "Sign in again". Before the browser opens it offers "What to
 * know" of each provider once (D6). While the session runs it shows its phase once, with the 4 steps of the connect
 * block: the phase comes from main (the sign-in progress with mode `repair`), never from a timer. When the session
 * ends it shows 1 outcome line for each account, with the texts of the connect block (D2). Settings and the Inbox
 * Sources popover show it; each account keeps its own Reconnect.
 */
import { useRef, useState } from 'react';
import { Button } from '../ui/button.js';
import { StatusMark } from '../StatusMark.js';
import { ImportEntry } from './ImportEntry.js';
import { connectBlockView, FactsRow } from './ConnectBlock.js';
import { useBrowserRepair } from '../../lib/useBrowserRepair.js';
import { useBrowserSignInProgressList } from '../../lib/useBrowserSignInProgress.js';
import {
  BROWSER_PROVIDER_NAMES,
  browserConnectSteps,
  browserRepairStateLine,
  browserSignInOutcomeText,
  type BrowserAccountKey,
  type BrowserProvider,
  type BrowserRepairCandidate,
  type BrowserRepairProgress,
  type BrowserSignInProgress,
} from '../../../../shared/web/browserSession.js';

export interface RepairSignInsProps {
  candidates: readonly BrowserRepairCandidate[];
  /** The account states of the open or the last repair session, or null before the first one. */
  progress: BrowserRepairProgress | null;
  /** The sign-in progress from main. Only the entries with mode `repair` are this session's. */
  signIns?: readonly BrowserSignInProgress[] | undefined;
  onStart(): void;
  /** A repair session is open. */
  running?: boolean;
}

/** The props of Repair sign-ins from main's repair state (`useBrowserRepair`) and the sign-in progress. */
export function useRepairSignIns(): RepairSignInsProps {
  const repair = useBrowserRepair();
  // The outcomes of a repair show only when it ran while the page was open: an old repair's outcomes do not show.
  const signIns = useBrowserSignInProgressList({ sinceMount: true });
  return {
    candidates: repair.candidates,
    progress: repair.progress,
    signIns,
    running: repair.running,
    onStart: () => void repair.start(),
  };
}

const keyOf = (account: BrowserAccountKey): string => `${account.provider}\u0000${account.accountKey}`;

export function RepairSignIns({
  candidates,
  progress,
  signIns = [],
  onStart,
  running = false,
}: RepairSignInsProps): JSX.Element | null {
  const [confirming, setConfirming] = useState(false);
  // An account that a repair fixed is no longer a candidate: its outcome line keeps the name it had.
  const labels = useRef(new Map<string, string>());
  for (const candidate of candidates) labels.current.set(keyOf(candidate.account), candidate.label);
  const providers = [...new Set(candidates.map((candidate) => candidate.account.provider))];
  const session = signIns.filter((each) => each.mode === 'repair');
  // Main reports each phase to every provider of the session: the phase is the same for each.
  const phase = session.find((each) => each.phase !== 'done') ?? null;
  const outcomes = session
    .filter((each) => each.phase === 'done')
    .flatMap((each) => (each.results ?? []).map((result) => ({ provider: each.provider, ...result })));
  if (candidates.length === 0 && !progress && session.length === 0) return null;

  return (
    <section className="settings-notes" aria-label="Repair sign-ins" data-testid="repair-sign-ins">
      {phase && phase.phase !== 'done' ? (
        <RepairPhase
          providers={[...new Set(session.map((each) => each.provider))]}
          progress={phase}
          phase={phase.phase}
        />
      ) : null}
      {outcomes.length > 0 ? (
        <ul className="settings-notes" data-testid="repair-progress">
          {outcomes.map((entry) => {
            const account = { provider: entry.provider, accountKey: entry.accountKey ?? '' };
            // For `limit`, the label of the result is the connected account that holds the limit. A key is never
            // shown: with no label the line names the provider.
            const name =
              labels.current.get(keyOf(account)) ??
              (entry.outcome === 'limit' ? null : entry.label) ??
              BROWSER_PROVIDER_NAMES[entry.provider];
            const text = browserSignInOutcomeText(
              entry.outcome,
              entry.provider,
              entry.outcome === 'limit' && entry.label ? { label: entry.label } : {},
            );
            return (
              <li key={keyOf(account)} className="settings-note" data-outcome={entry.outcome}>
                <StatusMark kind={entry.outcome === 'connected' ? 'on' : 'err'}>{`${name} · ${text}`}</StatusMark>
              </li>
            );
          })}
        </ul>
      ) : null}
      {confirming && !running ? (
        <>
          <div className="settings-connect__rows">
            {providers.map((provider) => (
              <FactsRow key={provider} provider={provider} named={providers.length > 1} />
            ))}
          </div>
          <div className="settings-account__actions">
            <Button
              type="button"
              size="compact"
              onClick={() => {
                setConfirming(false);
                onStart();
              }}
            >
              Continue
            </Button>
            <Button type="button" variant="secondary" size="compact" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : null}
      {!confirming && !running && !phase && candidates.length > 0 ? (
        <Button
          type="button"
          variant="secondary"
          size="compact"
          aria-label={`Repair sign-ins for ${candidates.length} ${candidates.length === 1 ? 'account' : 'accounts'}`}
          onClick={() => setConfirming(true)}
          data-testid="repair-sign-ins-start"
        >
          {`Repair sign-ins (${candidates.length})`}
        </Button>
      ) : null}
    </section>
  );
}

/** The phase of the session, once: 1 state line and the 4 steps, as the connect block shows them. */
function RepairPhase({
  providers,
  progress,
  phase,
}: {
  providers: readonly BrowserProvider[];
  progress: BrowserSignInProgress;
  phase: 'opening' | 'open' | 'checking';
}): JSX.Element {
  const view = connectBlockView(progress.provider, progress);
  // A session of several providers uses the steps of no single provider: the second step is "You sign in".
  const labels = browserConnectSteps(providers.length === 1 ? progress.provider : 'google');
  return (
    <div data-testid="repair-sign-ins-phase">
      <p className="settings-note" role="status" data-testid="repair-sign-ins-state">
        <StatusMark kind={view.mark}>{browserRepairStateLine(providers, phase)}</StatusMark>
      </p>
      <ImportEntry
        view={{ steps: labels.map((label, at) => ({ label, state: view.steps[at]! })), reach: null, facts: [] }}
        testId="repair-sign-ins-steps"
      />
    </div>
  );
}
