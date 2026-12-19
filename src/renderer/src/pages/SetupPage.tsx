import { TeamsSourceRow } from '../components/settings/TeamsSourceRow';
/**
 * /setup: first-run Setup (self-contained-mac-install D6, first-run-setup spec), macOS only. One page over existing
 * owners, in six steps:
 *   1. Sources: the checklist, grouped by brand as Settings groups it. Checking records intent (brief:updateSetup) and
 *      nothing else; a connected source shows as connected and is not offered.
 *   2. Import window: the shared BACKFILL_WINDOW_OPTIONS, handed to each brand hook's backfill days.
 *   3. macOS access: only with Messages checked. Settings' Full Disk Access deep link, the read-only brief:probeFda on
 *      window focus, and Relaunch after two misses following "I switched it on". The Apple sources read iCloud and
 *      need no macOS access (add-browser-session-sources 12.1).
 *   4. Connect: the checked sources one at a time, Google → Microsoft → Slack → WhatsApp → Apple → Messages →
 *      Obsidian, each through Settings' own Connect or add action (useSettingsActions) and its dialogs. A
 *      browser-session step shows Settings' connect block, with the phases and the result of its sign-in.
 *   5. Ask and 6. Search: Settings' own AiSettingsSection and SourceEmbeddingSection.
 * Nothing runs on mount but reads. Only Connect, Download and Start (inside the reused sections) act; Skip setup and
 * Finish record the choice and open the Inbox.
 */
import { Button, InlineAction } from '../components/ui/button.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AiSettingsSection } from '../components/AiSettingsSection.js';
import { SourceEmbeddingSection } from '../components/SourceEmbeddingSection.js';
import { SettingsDialogs } from '../components/settings/SettingsDialogs.js';
import { SettingsList } from '../components/settings/SettingsList.js';
import { StatusMark, type StatusMarkKind } from '../components/StatusMark.js';
import { SourceLogo } from '../components/ui/SourceLogo.js';
import { ChatSourceLogo } from '../components/chat/ChatSourceLogo.js';
import { Segmented } from '../components/ui/segmented.js';
import { brief } from '../lib/brief.js';
import { ipcErrorText } from '../lib/ipcErrorText.js';
import { rendererPlatform } from '../lib/platform';
import { applePermissions, brandViews } from '../lib/settingsBrands.js';
import { useSettingsActions, type SettingsActions } from '../lib/useSettingsActions.js';
import { ConnectBlock, connectBlockView } from '../components/settings/ConnectBlock.js';
import { useBrowserSignInProgressList } from '../lib/useBrowserSignInProgress.js';
import {
  needsFullDiskAccess,
  resumeStep,
  setupChecklist,
  SETUP_SOURCE_LINES,
  setupSteps,
  sourceConnected,
  unitConnected,
  walkUnits,
  type SetupStep,
  type WalkUnit,
} from '../lib/setupWalk.js';
import { BACKFILL_WINDOW_OPTIONS, type AllowedBackfillDays } from '../../../shared/web/backfillWindow.js';
import { SOURCE_DESCRIPTORS, type SourceKind } from '../../../shared/web/sourceDescriptors.js';
import {
  BROWSER_SOURCE_PROVIDER,
  isBrowserSource,
  type BrowserProvider,
  type BrowserSignInProgress,
} from '../../../shared/web/browserSession.js';
import type { SetupPatch, SetupState } from '../../../shared/web/types.js';
import '../styles/settings.css';
import '../styles/setup.css';

const STEP_LABEL: Record<SetupStep, string> = {
  sources: 'Sources',
  window: 'Import window',
  access: 'macOS access',
  connect: 'Connect',
  ask: 'Ask',
  search: 'Search',
};

export function SetupPage(): JSX.Element {
  if (rendererPlatform() !== 'darwin') return <Navigate to="/inbox" replace />;
  return <Setup />;
}

function Setup(): JSX.Element {
  const actions = useSettingsActions();
  const navigate = useNavigate();
  // Settings › Run setup opens the page with `{ from: 'settings' }`: a Setup it creates is not a first-run one, so it
  // does not reopen at launch (main keeps the origin of the record's first save).
  const fromSettings = (useLocation().state as { from?: unknown } | null)?.from === 'settings';
  // undefined while loading; null when the profile never recorded Setup.
  const [setup, setSetup] = useState<SetupState | null | undefined>(undefined);
  const [step, setStep] = useState<SetupStep | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void brief()
      .getSetup()
      .then((saved) => {
        if (live) setSetup(saved);
      })
      .catch((err) => {
        if (live) {
          setSetup(null);
          setSaveError(ipcErrorText(err));
        }
      });
    return () => {
      live = false;
    };
  }, []);

  const fdaGranted = actions.prefs?.permissions.full_disk_access === 'granted';
  // Resume where a reopened Setup left off, once the saved choices and the preferences are read.
  useEffect(() => {
    if (step !== null || setup === undefined || !actions.prefs) return;
    const resume = resumeStep(setup, fdaGranted);
    setStep(fromSettings && resume === 'window' ? 'sources' : resume);
  }, [step, setup, actions.prefs, fdaGranted, fromSettings]);

  const checked = setup?.checked ?? [];
  const importWindow = setup?.importWindow ?? null;
  // Every connect Setup starts takes this window, through the same backfill days Settings' pickers set.
  const {
    setGmailBackfillDays,
    setMailBackfillDays,
    setImessageBackfillDays,
    setOutlookBackfillDays,
    setSlackBackfillDays,
    setWhatsappBackfillDays,
  } = actions;
  useEffect(() => {
    if (importWindow === null) return;
    for (const set of [
      setGmailBackfillDays,
      setMailBackfillDays,
      setImessageBackfillDays,
      setOutlookBackfillDays,
      setSlackBackfillDays,
      setWhatsappBackfillDays,
    ])
      set(importWindow);
  }, [
    importWindow,
    setGmailBackfillDays,
    setMailBackfillDays,
    setImessageBackfillDays,
    setOutlookBackfillDays,
    setSlackBackfillDays,
    setWhatsappBackfillDays,
  ]);

  // A choice shows at once; main's answer then replaces it, the latest save winning. A refused save reads back the
  // saved Setup, so the page never shows a choice main did not record.
  const saves = useRef(0);
  const save = useCallback(
    async (change: SetupPatch): Promise<boolean> => {
      const id = ++saves.current;
      const patch: SetupPatch = fromSettings ? { ...change, startedFrom: 'settings' } : change;
      setSaveError(null);
      setSetup((old) => ({
        ...(old ?? { status: 'pending', checked: [], importWindow: null, updatedAt: 0, startedFrom: 'first-run' }),
        ...change,
      }));
      try {
        const saved = await brief().updateSetup(patch);
        if (id === saves.current) setSetup(saved);
        return true;
      } catch (err) {
        setSaveError(ipcErrorText(err));
        const saved = await brief()
          .getSetup()
          .catch(() => null);
        if (id === saves.current) setSetup(saved);
        return false;
      }
    },
    [fromSettings],
  );
  const close = useCallback(
    async (status: 'finished' | 'skipped') => {
      if (await save({ status })) navigate('/inbox');
    },
    [save, navigate],
  );

  const allSteps = setupSteps(checked, actions.statuses);
  const steps = fromSettings ? allSteps.filter((id) => id !== 'window') : allSteps;
  const current: SetupStep = step === null ? 'sources' : steps.includes(step) ? step : 'connect';
  const at = steps.indexOf(current);
  const next = steps[at + 1];
  const back = at > 0 ? steps[at - 1] : undefined;
  const ready = setup !== undefined && actions.prefs !== null && step !== null;

  return (
    <main className="settings-page setup-page" data-testid="setup-page" data-step={current} data-chosen="true">
      <div className={fromSettings ? 'settings-page__panes' : 'setup-page__standalone'}>
        {fromSettings && (
          <SettingsList
            current="general"
            availability={actions.statusAvailability}
            brands={brandViews(actions.statuses, rendererPlatform())}
          />
        )}
        <div className="settings-page__detail">
          {!fromSettings && (
            <header className="settings-page__header">
              <h1 className="page__title">Set up Brief</h1>
              <p className="settings-dek">
                Choose what Brief reads on this Mac, connect it, then choose where Ask runs. Nothing connects until you
                press Connect, and you can change everything later in Settings.
              </p>
            </header>
          )}
          <div className="setup-page__body">
            <ol className={fromSettings ? 'brief-visually-hidden' : 'setup-steps'} aria-label="Setup steps">
              {steps.map((id, i) => (
                <li key={id} className="setup-steps__item" aria-current={id === current ? 'step' : undefined}>
                  {i + 1}. {STEP_LABEL[id]}
                </li>
              ))}
            </ol>
            {saveError ? (
              <p role="alert" className="settings-failure">
                {saveError}
              </p>
            ) : null}
            {actions.error && current !== 'connect' ? (
              <p role="alert" className="settings-failure">
                {actions.error}
              </p>
            ) : null}
            {!ready ? (
              <p role="status">Loading…</p>
            ) : current === 'sources' ? (
              <>
                <SourcesStep actions={actions} checked={checked} onChange={(next) => void save({ checked: next })} />
                {fromSettings && (
                  <WindowStep inline value={importWindow} onChange={(days) => void save({ importWindow: days })} />
                )}
              </>
            ) : current === 'window' ? (
              <WindowStep value={importWindow} onChange={(days) => void save({ importWindow: days })} />
            ) : current === 'access' ? (
              <AccessStep actions={actions} granted={fdaGranted} />
            ) : current === 'connect' ? (
              <ConnectStep
                actions={actions}
                units={walkUnits(checked)}
                importWindow={importWindow}
                editWindow={() => setStep(fromSettings ? 'sources' : 'window')}
              />
            ) : current === 'ask' ? (
              <StepSection
                title="Set up Ask"
                dek="Choose where Ask runs. You can skip this step and choose later in Settings."
              >
                <AiSettingsSection section="setup" />
              </StepSection>
            ) : (
              <StepSection title="Set up Search" dek="Search · Final setup step">
                <SourceEmbeddingSection setup />
              </StepSection>
            )}
            <footer className="setup-page__footer">
              <InlineAction onClick={() => void close('skipped')} data-testid="setup-skip">
                Skip setup
              </InlineAction>
              <div className="setup-page__nav">
                {back ? (
                  <Button type="button" variant="secondary" onClick={() => setStep(back)} data-testid="setup-back">
                    Back
                  </Button>
                ) : null}
                {next ? (
                  <Button
                    type="button"
                    disabled={
                      !ready ||
                      (importWindow === null &&
                        (current === 'window' ||
                          (fromSettings && current === 'sources' && allSteps.includes('window'))))
                    }
                    onClick={() => setStep(next)}
                    data-testid="setup-continue"
                  >
                    Continue
                  </Button>
                ) : (
                  <Button
                    type="button"
                    disabled={!ready}
                    onClick={() => void close('finished')}
                    data-testid="setup-finish"
                  >
                    Finish
                  </Button>
                )}
              </div>
            </footer>
          </div>
        </div>
      </div>
      <SettingsDialogs actions={actions} />
    </main>
  );
}

function StepSection({ title, dek, children }: { title: string; dek: string; children: React.ReactNode }): JSX.Element {
  return (
    <section className="setup-step" aria-labelledby="setup-step-title">
      <h2 id="setup-step-title" className="setup-step__title">
        {title}
      </h2>
      <p className="settings-dek">{dek}</p>
      {children}
    </section>
  );
}

/** Step 1: the checklist. Nothing is checked by default; a connected source is shown as such and not offered. */
function SetupTeams({ actions, fallback = null }: { actions: SettingsActions; fallback?: React.ReactNode }) {
  const accounts =
    actions.statuses
      .find((s) => s.id === 'outlook-mail')
      ?.accounts?.filter((a) => a.microsoft?.accountType === 'work') ?? [];
  if (!accounts.length) return <>{fallback}</>;
  return (
    <>
      {accounts.map((account) => {
        const source = actions.teamsStates?.find((s) => s.accountKey === account.key);
        return (
          <section key={account.key} aria-label={account.label}>
            <h4>{account.label}</h4>
            <TeamsSourceRow
              accountKey={account.key}
              accountType="work"
              source={source}
              actions={actions}
              disabled={actions.busy || !source}
            />
          </section>
        );
      })}
    </>
  );
}

function SourcesStep({
  actions,
  checked,
  onChange,
}: {
  actions: SettingsActions;
  checked: readonly SourceKind[];
  onChange(next: SourceKind[]): void;
}): JSX.Element {
  const toggle = (source: SourceKind, on: boolean): void =>
    onChange(on ? [...checked.filter((s) => s !== source), source] : checked.filter((s) => s !== source));
  const loading = actions.statusAvailability === 'loading';
  return (
    <StepSection
      title="Choose sources"
      dek="Choose which sources to connect. You can skip any source and return later."
    >
      {setupChecklist(rendererPlatform()).map((group) => (
        <section key={group.id} className="settings-account" data-testid={`setup-brand-${group.id}`}>
          <header className="settings-account__head">
            <h3 className="settings-account__title">{group.label}</h3>
          </header>
          {group.sources.map((source) => {
            const connected = sourceConnected(actions.statuses, source);
            const line = SETUP_SOURCE_LINES[source];
            return (
              <div key={source} className="settings-app" data-testid={`setup-source-${source}`} title={line}>
                <SourceLogo source={source} size={20} className="settings-app__logo" />
                <div className="settings-app__main">
                  <p className="settings-app__name">{SOURCE_DESCRIPTORS[source].displayName}</p>
                  <p className="settings-note" id={`setup-hint-${source}`}>
                    {line}
                  </p>
                </div>
                <div className="settings-app__actions">
                  {connected ? (
                    <StatusMark kind="on">Connected</StatusMark>
                  ) : (
                    <label className="setup-check">
                      <input
                        type="checkbox"
                        checked={checked.includes(source)}
                        disabled={loading}
                        onChange={(e) => toggle(source, e.target.checked)}
                        data-testid={`setup-check-${source}`}
                        aria-label={`Read ${SOURCE_DESCRIPTORS[source].displayName}`}
                        aria-describedby={`setup-hint-${source}`}
                      />
                    </label>
                  )}
                </div>
              </div>
            );
          })}
          {group.id === 'microsoft' && (
            <SetupTeams
              actions={actions}
              fallback={
                <div className="settings-app" data-testid="setup-source-microsoft-teams">
                  <ChatSourceLogo source="teams" size={20} />
                  <div className="settings-app__main">
                    <p className="settings-app__name">Microsoft Teams</p>
                    <p className="settings-note" id="setup-hint-microsoft-teams">
                      Teams import is unavailable until source validation is complete. Choose saved conversations in
                      Microsoft settings after sign-in.
                    </p>
                  </div>
                  <div className="settings-app__actions">
                    <label className="setup-check">
                      <input
                        type="checkbox"
                        disabled
                        aria-label="Read Microsoft Teams"
                        aria-describedby="setup-hint-microsoft-teams"
                        data-testid="setup-check-microsoft-teams"
                      />
                    </label>
                  </div>
                </div>
              }
            />
          )}
        </section>
      ))}
    </StepSection>
  );
}

/** Step 2: one import window for every first import started here; each source's own Settings can change it later. */
function WindowStep({
  value,
  onChange,
  inline = false,
}: {
  value: AllowedBackfillDays | null;
  onChange(days: AllowedBackfillDays): void;
  inline?: boolean;
}): JSX.Element {
  const control = (
    <Segmented
      label="Import window"
      value={value === null ? '' : String(value)}
      onChange={(days) => onChange(Number(days) as AllowedBackfillDays)}
      testId="setup-window"
      options={BACKFILL_WINDOW_OPTIONS.map((opt) => ({
        value: String(opt.days),
        label: opt.label,
        testId: `setup-window-${opt.days}`,
      }))}
    />
  );
  if (inline)
    return (
      <section className="settings-first-import">
        <h3>First imports</h3>
        {control}
      </section>
    );
  return (
    <StepSection
      title="How far back to import"
      dek="Mail, Messages, WhatsApp and Slack use this window for the first import. Other sources use their usual Settings behavior."
    >
      {control}
    </StepSection>
  );
}

/**
 * Step 3: Full Disk Access. The button opens Settings' deep link; returning to Brief re-runs the read-only probe
 * Settings uses. A granted probe marks the step done in this window (no restart); two misses after the person says
 * they switched Brief on offer Relaunch, since macOS sometimes applies the grant only to a new process.
 */
function AccessStep({ actions, granted }: { actions: SettingsActions; granted: boolean }): JSX.Element {
  const view = applePermissions(actions.prefs, actions.statuses).find((p) => p.id === 'full_disk_access')!;
  const [opened, setOpened] = useState(false);
  const [claimed, setClaimed] = useState(false);
  const [misses, setMisses] = useState(0);
  const [checking, setChecking] = useState(false);
  const { prefs, setPrefs, setError } = actions;
  const recheck = useCallback(
    async (afterClaim: boolean) => {
      if (granted) return;
      setChecking(true);
      try {
        if ((await brief().probeFda()) === 'granted') {
          // Observed now, in this process: the Messages Connect gate reads it without a restart. Main records the grant
          // itself when Messages connects.
          if (prefs) setPrefs({ ...prefs, permissions: { ...prefs.permissions, full_disk_access: 'granted' } });
        } else if (afterClaim) setMisses((n) => n + 1);
      } catch (err) {
        setError(ipcErrorText(err));
      } finally {
        setChecking(false);
      }
    },
    [granted, prefs, setPrefs, setError],
  );
  useEffect(() => {
    if (granted || (!opened && !claimed)) return;
    const onFocus = (): void => void recheck(claimed);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [granted, opened, claimed, recheck]);

  return (
    <StepSection
      title="Full Disk Access"
      dek={`${SOURCE_DESCRIPTORS.imessage.displayName} keeps its data in files macOS protects. Brief reads them only after you switch Brief on under System Settings › Privacy & Security › Full Disk Access.`}
    >
      <div className="settings-permission" data-testid="setup-access">
        <div className="settings-app__main">
          <p className="settings-app__name">Full Disk Access</p>
          <StatusMark kind={granted ? 'on' : 'need'} testId="setup-access-status">
            {granted ? 'Granted' : checking ? 'Checking…' : 'Still needed'}
          </StatusMark>
          {!granted ? (
            <p className="settings-note">
              Open System Settings, switch Brief on, then come back. Your other sources can connect without it.
            </p>
          ) : null}
        </div>
        {!granted ? (
          <div className="settings-app__actions">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => {
                setOpened(true);
                void brief()
                  .openExternal(view.url)
                  .catch((err: unknown) => setError(ipcErrorText(err)));
              }}
              data-testid="setup-access-open"
            >
              Open System Settings
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={checking}
              onClick={() => {
                setClaimed(true);
                void recheck(true);
              }}
              data-testid="setup-access-claim"
            >
              I switched it on
            </Button>
          </div>
        ) : null}
      </div>
      {!granted && misses >= 2 ? (
        <div className="settings-banner" data-testid="setup-access-relaunch">
          <span>macOS may apply Full Disk Access only after Brief restarts. Setup reopens where you left it.</span>
          <Button type="button" size="compact" onClick={() => void actions.onRestartForFda()}>
            Relaunch Brief
          </Button>
        </div>
      ) : null}
    </StepSection>
  );
}

/**
 * `incomplete`: a browser sign-in whose connect block states a result that connected no account
 * (clarify-source-connection-settings, first-run-setup "Setup shows the same sign-in phases as Settings").
 */
type Outcome = 'connected' | 'declined' | 'incomplete' | 'failed' | 'skipped' | 'open';
const OUTCOME_MARK: Record<Outcome, { kind: StatusMarkKind; text: string }> = {
  connected: { kind: 'on', text: 'Connected' },
  declined: { kind: 'need', text: 'Declined' },
  incomplete: { kind: 'need', text: 'Sign-in not completed' },
  failed: { kind: 'err', text: 'Failed' },
  skipped: { kind: 'off', text: 'Skipped' },
  open: { kind: 'off', text: 'Not connected' },
};
/** The add action of a step that has no connect block. */
const ADD_LABEL: Partial<Record<WalkUnit['brand'], string>> = {
  obsidian: 'Add Obsidian vault',
};
/** A note under the current step of a source that has no connect block. */
const UNIT_NOTE: Partial<Record<WalkUnit['brand'], string>> = {
  obsidian: 'New vaults start as Mixed (work and personal); change it in Settings › Obsidian.',
};

/**
 * Step 4: the walk. Each step starts Settings' own Connect or add action, which carries the import window; its
 * outcome comes from the connector status Settings reads, so a source connected in Settings meanwhile shows connected
 * and leaves the walk. A declined, failed, not completed or skipped step never stops the walk; imports go on in the
 * background. A browser-session step shows Settings' connect block: its phases come from main, and the window opens
 * only from the user's click (add-browser-session-sources D3, D13). The walk goes on from a browser-session step only
 * after its connect returned and the block states the result. A result that connected nothing offers "Try again" in
 * the block while the walk goes on; a cancel keeps the step current.
 */
function ConnectStep({
  actions,
  units,
  importWindow,
  editWindow,
}: {
  actions: SettingsActions;
  units: WalkUnit[];
  importWindow: AllowedBackfillDays | null;
  editWindow(): void;
}): JSX.Element {
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [tried, setTried] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState<string | null>(null);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const signIns = useBrowserSignInProgressList();
  const failure = attempt === 'obsidian' ? actions.obsidianNotice : actions.error;
  // A connect's failure lands in Settings' shared error (or Obsidian's notice): keep it on the step that started it.
  useEffect(() => {
    if (attempt === null || !failure || actions.connectingId !== null) return;
    setFailures((old) => (old[attempt] === failure ? old : { ...old, [attempt]: failure }));
  }, [attempt, failure, actions.connectingId]);
  // A step's connect has ended once Settings' connecting id returns to none after it was set.
  const connecting = useRef<string | null>(null);
  useEffect(() => {
    if (actions.connectingId !== null) connecting.current = actions.connectingId;
    else if (connecting.current !== null && attempt !== null) {
      connecting.current = null;
      setSettled((old) => new Set(old).add(attempt));
    }
  }, [actions.connectingId, attempt]);

  if (units.length === 0)
    return (
      <StepSection title="Connect" dek="You chose no sources. Continue to Ask, or go back and choose some.">
        {null}
      </StepSection>
    );

  const permissions = applePermissions(actions.prefs, actions.statuses);
  // A browser-session sign-in (add-browser-session-sources D3): the window does not close by itself.
  const providerOf = (unit: WalkUnit): BrowserProvider | null =>
    unit.key === 'apple' || unit.sources.some(isBrowserSource)
      ? (BROWSER_SOURCE_PROVIDER[unit.connectId] ?? null)
      : null;
  /**
   * The sign-in progress that the step's connect block shows: a sign-in in progress, or the result of a sign-in that
   * this Setup started. A result of an earlier sign-in, from before Setup, is not this step's.
   */
  const progressOf = (unit: WalkUnit): BrowserSignInProgress | null => {
    const provider = providerOf(unit);
    const progress = provider ? (signIns.find((each) => each.provider === provider) ?? null) : null;
    return progress && (progress.phase !== 'done' || tried.has(unit.key)) ? progress : null;
  };
  const outcomeOf = (unit: WalkUnit): Outcome => {
    if (unitConnected(unit, actions.statuses)) return 'connected';
    if (skipped.has(unit.key)) return 'skipped';
    if (tried.has(unit.key)) {
      if (unit.sources.some((s) => actions.statuses.find((row) => row.id === s)?.status === 'permission-denied'))
        return 'declined';
      if (failures[unit.key]) return 'failed';
      // The connect returned, and the block states a result that connected nothing.
      const provider = providerOf(unit);
      const progress = progressOf(unit);
      if (
        provider &&
        settled.has(unit.key) &&
        progress?.phase === 'done' &&
        connectBlockView(provider, progress).mark === 'err'
      )
        return 'incomplete';
    }
    return 'open';
  };
  const outcomes = units.map(outcomeOf);
  const currentIndex = outcomes.indexOf('open');
  const off = actions.busy || actions.statusAvailability !== 'current';
  const connect = (unit: WalkUnit): void => {
    setAttempt(unit.key);
    setTried((old) => new Set(old).add(unit.key));
    setFailures(({ [unit.key]: _dropped, ...rest }) => rest);
    setSettled((old) => {
      const next = new Set(old);
      next.delete(unit.key);
      return next;
    });
    setSkipped((old) => {
      const next = new Set(old);
      next.delete(unit.key);
      return next;
    });
    if (unit.brand === 'obsidian')
      void actions.onObsidian(() => brief().connectConnector('obsidian', { context: 'ambiguous' }));
    else void actions.onConnect(unit.connectId);
  };
  const skip = (unit: WalkUnit): void => setSkipped((old) => new Set(old).add(unit.key));
  const currentUnit = units[currentIndex];
  const currentName =
    currentUnit?.sources.length === 1 ? SOURCE_DESCRIPTORS[currentUnit.sources[0]!].displayName : currentUnit?.label;
  const windowLabel = BACKFILL_WINDOW_OPTIONS.find((option) => option.days === importWindow)?.label;

  return (
    <StepSection
      title={currentName ? `Connect ${currentName}` : 'Connect your sources'}
      dek={
        currentUnit
          ? `Source ${currentIndex + 1} of ${units.length}. Imports continue in the background.`
          : 'Continue to Ask, or return to a source to try again.'
      }
    >
      {units.map((unit, i) => {
        const outcome = outcomes[i]!;
        const isCurrent = i === currentIndex;
        const mark = isCurrent ? { kind: 'off' as const, text: 'Next' } : OUTCOME_MARK[outcome];
        const provider = providerOf(unit);
        const progress = progressOf(unit);
        // macOS access applies only to Messages, which reads this Mac.
        const permission = unit.sources.some((s) => needsFullDiskAccess(s))
          ? permissions.find((p) => p.id === 'full_disk_access')
          : undefined;
        const retry = outcome === 'declined' || outcome === 'failed' || outcome === 'incomplete';
        const offered = isCurrent || retry || outcome === 'skipped';
        const signingIn =
          (actions.connectingId !== null && unit.sources.some((s) => s === actions.connectingId)) ||
          (progress !== null && progress.phase !== 'done');
        return (
          <div
            key={unit.key}
            className="settings-app setup-walk__step"
            data-testid={`setup-walk-${unit.key}`}
            data-outcome={isCurrent ? 'current' : outcome}
          >
            <SourceLogo source={unit.sources[0]!} size={20} className="settings-app__logo" />
            <div className="settings-app__main">
              <p className="settings-app__name">{unit.label}</p>
              <StatusMark kind={mark.kind} testId={`setup-walk-${unit.key}-status`}>
                {mark.text}
              </StatusMark>
              {unit.brand !== 'apple' && unit.sources.length > 1 ? (
                <p className="settings-note">{unit.sources.map((s) => SOURCE_DESCRIPTORS[s].displayName).join(', ')}</p>
              ) : null}
            </div>
            {unit.brand === 'microsoft' && outcome === 'connected' && <SetupTeams actions={actions} />}
            {outcome !== 'connected' && offered ? (
              <div className="settings-app__actions">
                {provider ? null : (
                  <Button
                    type="button"
                    size="compact"
                    variant={isCurrent ? 'default' : 'secondary'}
                    disabled={off}
                    onClick={() => connect(unit)}
                    data-testid={`setup-connect-${unit.key}`}
                  >
                    {retry ? 'Retry' : (ADD_LABEL[unit.brand] ?? 'Connect')}
                  </Button>
                )}
                {signingIn && !provider ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    onClick={() => void actions.onCancelConnect(actions.connectingId!)}
                  >
                    Cancel
                  </Button>
                ) : !signingIn && outcome !== 'skipped' ? (
                  <InlineAction disabled={off} onClick={() => skip(unit)} data-testid={`setup-skip-${unit.key}`}>
                    Skip
                  </InlineAction>
                ) : null}
              </div>
            ) : null}
            {outcome !== 'connected' && (isCurrent || retry || (provider && (offered || progress))) ? (
              <div className="settings-app__notes">
                {isCurrent &&
                  windowLabel &&
                  unit.sources.some((source) => setupSteps([source], []).includes('window')) && (
                    <p className="settings-note">
                      Import window · {windowLabel} <InlineAction onClick={editWindow}>Change</InlineAction>
                    </p>
                  )}
                {isCurrent && UNIT_NOTE[unit.brand] ? <p className="settings-note">{UNIT_NOTE[unit.brand]}</p> : null}
                {provider ? (
                  <ConnectBlock
                    provider={provider}
                    progress={progress}
                    onConnect={() => connect(unit)}
                    onTryAgain={() => connect(unit)}
                    onCancel={() =>
                      void actions.onCancelConnect(actions.connectingId ?? progress?.source ?? unit.connectId)
                    }
                    chooser={{
                      choice: actions.signedInChoices.find((choice) => choice.provider === provider) ?? null,
                      busy: actions.signedInBusy || off,
                      onConnect: (from, keys) => void actions.onConnectSignedIn(from, keys),
                      onDismiss: actions.onDismissSignedIn,
                    }}
                    disabled={off}
                    actionTestIds={{
                      connect: `setup-connect-${unit.key}`,
                      'try-again': `setup-connect-${unit.key}`,
                      cancel: `setup-cancel-${unit.key}`,
                    }}
                  />
                ) : null}
                {outcome === 'declined' ? (
                  <p className="settings-failure" role="note">
                    Access was declined. You can allow Brief under System Settings › Privacy &amp; Security
                    {permission ? ` › ${permission.label}` : ''}, then Retry.
                    {permission ? (
                      <InlineAction
                        type="button"

                        onClick={() => void brief().openExternal(permission.url)}
                      >
                        Open System Settings
                      </InlineAction>
                    ) : null}
                  </p>
                ) : null}
                {outcome === 'failed' ? (
                  <p className="settings-failure" role="note">
                    {failures[unit.key]}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </StepSection>
  );
}
