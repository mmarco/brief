/**
 * The connect block (clarify-source-connection-settings D3, docs/DESIGN.md "Connect block"): where a browser sign-in
 * starts. A title, 1 state line, 1 action and the 4 steps of a sign-in, drawn with the Import Entry steps. The phase
 * comes from main (`useBrowserSignInProgress`), never from a timer. The block holds no text of its own: every string
 * comes from `src/shared/web/browserSession.ts`. Under the block, 2 rows (D6): the first import window for a source that
 * takes one, and "What to know", which opens the facts of the sign-in in a Popover. The Google block shows the Drive
 * disclosure at once (add-browser-session-sources D13).
 */
import { Button, InlineAction } from '../ui/button.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.js';
import { Segmented } from '../ui/segmented.js';
import { StatusMark, type StatusMarkKind } from '../StatusMark.js';
import { ImportEntry } from './ImportEntry.js';
import type { ImportStepView } from '../../lib/settingsBrands.js';
import { BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/backfillWindow.js';
import {
  BROWSER_CONNECT_ROWS,
  BROWSER_CONNECT_STEP_STATES,
  BROWSER_CONNECT_TITLES,
  BROWSER_DRIVE_DISCLOSURE,
  BROWSER_PROVIDER_NAMES,
  browserConnectActionLabel,
  browserConnectFactsActionName,
  browserConnectLimitLine,
  browserConnectStateLine,
  browserConnectSteps,
  browserConnectWhatToKnow,
  browserSignInCanTryAgain,
  browserSignInFailedStep,
  browserSignInOutcomeText,
  type BrowserProvider,
  type BrowserSignInProgress,
  type BrowserSignInResultEntry,
} from '../../../../shared/web/browserSession.js';
import { SignedInChooser, type SignedInChooserProps } from './SignedInChooser.js';
import './connect-block.css';

export interface ConnectBlockProps {
  compact?: boolean;
  extraFacts?: readonly string[];
  provider: BrowserProvider;
  /** The sign-in progress of this provider from main, or null when no sign-in ran. */
  progress: BrowserSignInProgress | null;
  /** Starts a sign-in. */
  onConnect(): void;
  /** Ends the sign-in while Chrome opens or is open. */
  onCancel(): void;
  /** Starts a new sign-in after a failure that the user can repair. */
  onTryAgain(): void;
  /** The provider holds as many accounts as Brief can connect: the label of the connected account. No Connect. */
  limitReached?: { label: string } | null | undefined;
  /** The signed-in accounts that a Connect found and did not bind, shown after the result `several-signed-in`. */
  chooser?: SignedInChooserProps | null | undefined;
  /** The first import window of a new account, for a source that takes one: the row "First import reaches back". */
  importWindow?: ConnectImportWindow | null | undefined;
  /** Another account of this provider is already connected. */
  additionalAccount?: boolean | undefined;
  /** Settings cannot change now (for example, the status is not available): the action waits. */
  disabled?: boolean | undefined;
  /** The test id of the action in each of its forms, where a page keeps an earlier id. Default: `connect-block-action`. */
  actionTestIds?: Partial<Record<Action, string>> | undefined;
}

/** How far back the first import of a new account reaches, in days, with its choices. */
export interface ConnectImportWindow {
  value: number;
  onChange(days: number): void;
  /** The choices. Default: the shared import windows (3, 6, 12 and 24 months). */
  options?: ReadonlyArray<{ days: number; label: string }> | undefined;
  /** The test id of the choice. Each option gets `<testId>-<days>`. */
  testId?: string | undefined;
}

type Action = 'connect' | 'try-again' | 'cancel';
type StepState = ImportStepView['state'];

/** What the block shows: the state line with its mark, the 1 action, and the state of each of the 4 steps. */
export interface ConnectBlockView {
  mark: StatusMarkKind;
  line: string;
  action: Action | null;
  steps: readonly [StepState, StepState, StepState, StepState];
}

const IDLE_STEPS: ConnectBlockView['steps'] = ['next', 'next', 'next', 'next'];

/**
 * The result that the block states. A Connect has 1 entry. A repair session has 1 for each account: the block states
 * the first that connected nothing, else the first.
 */
function resultOf(progress: BrowserSignInProgress): BrowserSignInResultEntry | null {
  const results = progress.results ?? [];
  return results.find((each) => each.outcome !== 'connected' && each.outcome !== 'cancelled') ?? results[0] ?? null;
}

/**
 * The steps of a failed result: the steps before the failed step are done. When step 1 failed, Chrome did not open
 * and the steps after it are not reached. Else the window opened and closed, and Brief checked: they are done.
 */
function failedSteps(failed: 1 | 2 | 3 | 4): ConnectBlockView['steps'] {
  const state = (step: number): StepState =>
    step === failed ? 'failed' : step < failed || failed > 1 ? 'done' : 'next';
  return [state(1), state(2), state(3), state(4)];
}

/**
 * The view of the block for a provider, its progress and its account limit (DESIGN.md "Connect block", phases 1 to 6).
 * `chooserOpen`: the list of signed-in accounts to choose from shows, and is the action of the result
 * `several-signed-in`. A repair session shows its phase with no action: its Cancel is not the block's, and its results
 * are listed by Repair sign-ins. After a repair the block is in its first state.
 */
export function connectBlockView(
  provider: BrowserProvider,
  progress: BrowserSignInProgress | null,
  limitReached: { label: string } | null = null,
  chooserOpen = false,
  additionalAccount = false,
): ConnectBlockView {
  const own = progress?.provider === provider ? progress : null;
  const repair = own?.mode === 'repair';
  const mine = repair && own?.phase === 'done' ? null : own;
  const result = mine?.phase === 'done' ? resultOf(mine) : null;
  const failed = result ? browserSignInFailedStep(result.outcome) : null;
  if (result && failed !== null)
    return {
      mark: 'err',
      line: browserSignInOutcomeText(result.outcome, provider, result.label ? { label: result.label } : {}),
      // A result that a new sign-in cannot repair keeps the first action, so the block never loses it. Only the limit
      // that is really reached, and the list to choose from, leave no action.
      action: browserSignInCanTryAgain(result.outcome)
        ? 'try-again'
        : limitReached || (result.outcome === 'several-signed-in' && chooserOpen)
          ? null
          : 'connect',
      steps: failedSteps(failed),
    };
  switch (mine?.phase) {
    case 'opening':
      return {
        mark: 'busy',
        line: browserConnectStateLine(provider, 'opening'),
        action: repair ? null : 'cancel',
        steps: ['now', 'next', 'next', 'next'],
      };
    case 'open':
      return {
        mark: 'need',
        line: browserConnectStateLine(provider, 'open'),
        action: repair ? null : 'cancel',
        steps: ['done', 'now', 'next', 'next'],
      };
    case 'checking':
      return {
        mark: 'busy',
        line: browserConnectStateLine(provider, 'checking'),
        action: null,
        steps: ['done', 'done', 'done', 'now'],
      };
    default:
      // No sign-in, or one that connected or that the user cancelled: the block returns to its first state.
      return limitReached
        ? {
            mark: 'off',
            line: browserConnectLimitLine(provider, limitReached.label),
            action: null,
            steps: IDLE_STEPS,
          }
        : {
            mark: 'off',
            line: browserConnectStateLine(provider, 'idle', additionalAccount),
            action: 'connect',
            steps: IDLE_STEPS,
          };
  }
}

/** True when the block shows the list of signed-in accounts to choose from (the result `several-signed-in`). */
export function connectBlockChoosing(provider: BrowserProvider, progress: BrowserSignInProgress | null): boolean {
  return (
    progress?.provider === provider &&
    progress.mode !== 'repair' &&
    progress.phase === 'done' &&
    resultOf(progress)?.outcome === 'several-signed-in'
  );
}

export function ConnectBlock({
  compact = false,
  extraFacts = [],
  provider,
  progress,
  onConnect,
  onCancel,
  onTryAgain,
  limitReached = null,
  chooser = null,
  importWindow = null,
  additionalAccount = false,
  disabled = false,
  actionTestIds = {},
}: ConnectBlockProps): JSX.Element {
  const choosing = connectBlockChoosing(provider, progress);
  const view = connectBlockView(
    provider,
    progress,
    limitReached,
    choosing && !!chooser?.choice?.accounts.length,
    additionalAccount,
  );
  const compactLimit = compact && limitReached && view.line === browserConnectLimitLine(provider, limitReached.label);
  const checking = progress?.provider === provider && progress.phase === 'checking';
  const stateLine = (
    <p
      className={
        compact && (checking || (additionalAccount && !limitReached && view.steps === IDLE_STEPS))
          ? 'brief-visually-hidden'
          : 'settings-connect__state'
      }
      role="status"
      data-testid="connect-block-state"
    >
      <StatusMark kind={view.mark}>{view.line}</StatusMark>
    </p>
  );
  const driveDisclosure =
    provider === 'google' ? (
      <p className="settings-note" data-testid="connect-block-drive">
        {BROWSER_DRIVE_DISCLOSURE}
      </p>
    ) : null;
  const labels = browserConnectSteps(provider);
  const run: Record<Action, () => void> = { connect: onConnect, 'try-again': onTryAgain, cancel: onCancel };
  return (
    <div
      className="settings-connect-group"
      data-compact={compact || undefined}
      data-checking={checking || undefined}
      data-testid={`connect-block-${provider}`}
    >
      <section className="settings-connect" aria-label={BROWSER_CONNECT_TITLES[provider]}>
        <header className="settings-connect__head">
          <div className="settings-connect__who">
            <h3 className="settings-connect__title">{BROWSER_CONNECT_TITLES[provider]}</h3>
            {compactLimit ? (
              <details className="settings-connect__limit">
                <summary>Connection limit reached</summary>
                {stateLine}
              </details>
            ) : (
              stateLine
            )}
          </div>
          {view.action ? (
            <Button
              type="button"
              // The page action of the block: the default size, as on the Subframe page.
              size={compact ? 'compact' : 'default'}
              variant={view.action === 'cancel' ? 'secondary' : 'default'}
              // Cancel stays available: it only ends a sign-in.
              disabled={disabled && view.action !== 'cancel'}
              onClick={run[view.action]}
              data-testid={actionTestIds[view.action] ?? 'connect-block-action'}
            >
              {browserConnectActionLabel(provider, view.action)}
            </Button>
          ) : null}
        </header>
        {(!compact || view.steps !== IDLE_STEPS) && (
          <ImportEntry
            view={{ steps: labels.map((label, at) => ({ label, state: view.steps[at]! })), reach: null, facts: [] }}
            testId="connect-block-steps"
            stateNames={BROWSER_CONNECT_STEP_STATES}
          />
        )}
        {!compact && driveDisclosure}
        {choosing && chooser ? <SignedInChooser {...chooser} /> : null}
      </section>
      <div className="settings-connect__rows">
        {importWindow ? <WindowRow choice={importWindow} disabled={disabled} /> : null}
        <FactsRow provider={provider} extraFacts={extraFacts} />
      </div>
      {compact && driveDisclosure}
    </div>
  );
}

/** The row "First import reaches back" with the Segmented choice of the window. */
function WindowRow({ choice, disabled }: { choice: ConnectImportWindow; disabled: boolean }): JSX.Element {
  const options = choice.options ?? BACKFILL_WINDOW_OPTIONS;
  return (
    <div className="settings-connect__row" data-testid="connect-block-window">
      <span>{BROWSER_CONNECT_ROWS.window}</span>
      <Segmented
        label={BROWSER_CONNECT_ROWS.window}
        value={String(choice.value)}
        testId={choice.testId}
        options={options.map((option) => ({
          value: String(option.days),
          label: option.label,
          disabled,
          testId: choice.testId ? `${choice.testId}-${option.days}` : undefined,
        }))}
        onChange={(days) => choice.onChange(Number(days))}
      />
    </div>
  );
}

/**
 * The row "Sign-in alerts, passkeys, terms and limits": "What to know" opens the facts in a Popover. `named`: the row
 * starts with the provider's name, for a place that lists several providers (Repair sign-ins).
 */
export function FactsRow({
  provider,
  named = false,
  extraFacts = [],
}: {
  provider: BrowserProvider;
  named?: boolean;
  extraFacts?: readonly string[];
}): JSX.Element {
  return (
    <div className="settings-connect__row" data-testid="connect-block-facts">
      <span>
        {named ? `${BROWSER_PROVIDER_NAMES[provider]} · ${BROWSER_CONNECT_ROWS.facts}` : BROWSER_CONNECT_ROWS.facts}
      </span>
      <Popover>
        <PopoverTrigger asChild>
          <InlineAction
            size="small"
            aria-label={browserConnectFactsActionName(provider)}
            data-testid="connect-block-what-to-know"
          >
            {BROWSER_CONNECT_ROWS.factsAction}
          </InlineAction>
        </PopoverTrigger>
        <PopoverContent aria-label={BROWSER_CONNECT_ROWS.facts}>
          <ul className="settings-connect__facts">
            {[...browserConnectWhatToKnow(provider), ...extraFacts].map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
