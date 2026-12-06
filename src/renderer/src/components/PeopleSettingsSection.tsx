/**
 * Settings › People (refresh-people-and-suggest-groups D3): automatic Group suggestions, off until the user enables
 * them for the backend and model selected in Settings › AI provider, with their own grouping instructions, status and an
 * explicit Retry. Opening this page starts nothing; a failed save keeps the draft.
 */
import { useEffect, useId, useState } from 'react';
import { brief } from '../lib/brief.js';
import { DrilldownLink as Link } from './NavigationLink.js';
import { Button } from './ui/button.js';
import { ASK_BACKEND_LABELS, isAskBackendId } from '../../../shared/web/askBackends.js';
import type {
  GroupSuggestionSettingsView,
  GroupSuggestionStatus,
} from '../../../shared/web/contactGroupSuggestions.js';

const backendLabel = (backend: string): string => (isAskBackendId(backend) ? ASK_BACKEND_LABELS[backend] : backend);

/** Where conversation text goes for the selected backend, in the user's words. */
export function disclosureText(view: Pick<GroupSuggestionSettingsView, 'backend' | 'modelId'>): string {
  const model = view.modelId ?? 'its default model';
  if (view.backend === 'llamacpp')
    return `Brief analyzes recent conversation text automatically with ${model} on this Mac's local server. Nothing leaves this Mac.`;
  if (view.backend === 'llmapi')
    return `Brief sends recent conversation text automatically to llmapi.ai, which forwards it to the provider of ${model}.`;
  if (view.backend === 'openrouter')
    return `Brief sends recent conversation text automatically to OpenRouter, which forwards it to the provider of ${model}.`;
  if (view.backend === 'openai') return `Brief sends recent conversation text automatically to OpenAI for ${model}.`;
  if (view.backend === 'anthropic')
    return `Brief sends recent conversation text automatically to Anthropic for ${model}.`;
  // A provider this build does not know: name it rather than guess a company.
  return `Brief sends recent conversation text automatically to ${backendLabel(view.backend)} for ${model}.`;
}

/** The analysis status in the user's words; never message text. */
export function statusText(view: GroupSuggestionSettingsView, status: GroupSuggestionStatus | null): string {
  if (!view.enabled) return 'Automatic suggestions are off.';
  if (view.consentedRoute !== view.routeFingerprint || status?.readiness === 'consent-required')
    return 'Paused: the AI provider or model changed. Enable suggestions for the current model to resume.';
  if (status?.readiness === 'missing-key')
    return `Paused: ${backendLabel(view.backend)} needs its own key. Add it on the AI provider tab.`;
  if (!status) return 'Checking status…';
  if (status.run === 'running' || status.run === 'queued') return 'Analyzing recent conversations…';
  if (status.run === 'failed')
    return status.failure === 'provider-error' && view.backend === 'llamacpp'
      ? 'The last analysis failed: the local model server is unavailable.'
      : status.failure === 'timeout'
        ? 'The last analysis took too long and stopped.'
        : `The last analysis failed (${status.failure ?? 'unknown'}).`;
  if (status.run === 'interrupted') return 'The last analysis was interrupted when Brief quit.';
  if (status.run === 'insufficient-evidence') return 'Not enough recent conversation text to suggest groups yet.';
  if (status.run === 'succeeded') {
    const c = status.coverage;
    return c
      ? `Last analysis: ${c.selectedRecords.toLocaleString()} records from ${c.selectedConversations.toLocaleString()} conversations in the last ${c.windowDays} days${c.partial ? ' (a sample)' : ''}.`
      : 'Suggestions are up to date.';
  }
  return 'Waiting for new conversations to analyze.';
}

export function PeopleSettingsSection(): JSX.Element {
  const id = useId();
  const [view, setView] = useState<GroupSuggestionSettingsView | null>(null);
  const [status, setStatus] = useState<GroupSuggestionStatus | null>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [instructionsProblem, setInstructionsProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let live = true;
    void brief()
      .getGroupSuggestionSettings()
      .then(
        (next) => {
          if (!live) return;
          if (!next) {
            setLoadError(true);
            return;
          }
          setView(next);
          setDraft(next.instructions);
        },
        () => live && setLoadError(true),
      );
    void brief()
      .getContactGroupSuggestionStatus()
      .then(
        (next) => live && setStatus(next),
        () => undefined,
      );
    const off = brief().onContactGroupSuggestionStatus?.((next) => setStatus(next));
    return () => {
      live = false;
      off?.();
    };
  }, []);

  if (loadError)
    return (
      <p role="alert" className="settings-page__hint">
        People settings could not be loaded.
      </p>
    );
  if (!view)
    return (
      <p role="status" className="settings-page__hint">
        Loading…
      </p>
    );

  const save = async (patch: { enabled?: boolean; expectedRoute?: string; instructions?: string }): Promise<void> => {
    setSaving(true);
    setProblem(null);
    try {
      const next = await brief().saveGroupSuggestionSettings(patch);
      setView(next);
      if (patch.instructions !== undefined) {
        setDraft(next.instructions);
        setInstructionsProblem(null);
      }
      void brief()
        .getContactGroupSuggestionStatus()
        .then(setStatus, () => undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (patch.instructions !== undefined)
        setInstructionsProblem(
          /instructions-required/.test(message)
            ? 'Enter grouping instructions, or Reset to default.'
            : `The instructions could not be saved (${message}). Your draft is kept; try Save again.`,
        );
      else if (/route-changed/.test(message)) {
        // The AI provider or model changed since this page was drawn: show the new disclosure first.
        setProblem('The AI provider or model changed. Read the updated disclosure, then enable again.');
        void brief()
          .getGroupSuggestionSettings()
          .then(
            (next) => next && setView(next),
            () => undefined,
          );
      } else setProblem(`The setting could not be saved (${message}).`);
    } finally {
      setSaving(false);
    }
  };
  const consentCurrent = view.consentedRoute === view.routeFingerprint;
  const canRetry =
    view.enabled &&
    consentCurrent &&
    status?.readiness === 'ready' &&
    status.run !== 'running' &&
    status.run !== 'queued';

  return (
    <>
      <section className="settings-page__section" aria-labelledby={`${id}-auto`}>
        <h3 id={`${id}-auto`} className="settings-page__connector-name">
          Automatic group suggestions
        </h3>
        <label className="settings-page__switch">
          <input
            type="checkbox"
            checked={view.enabled && consentCurrent}
            disabled={saving}
            onChange={(e) =>
              void save(e.target.checked ? { enabled: true, expectedRoute: view.routeFingerprint } : { enabled: false })
            }
            data-testid="people-suggestions-enabled"
          />
          Suggest groups automatically
        </label>
        <p className="settings-page__hint" data-testid="people-disclosure">
          {disclosureText(view)} It reads up to 200 messages from 50 conversations of the last 90 days, at most a few
          times a day. Suggestions change nothing until you create a group.
        </p>
        <div className="settings-provider-choice">
          <span>Provider · {backendLabel(view.backend)}</span>
          <Link to="/settings/search-and-assistant?tab=ai-provider">Change in AI provider</Link>
        </div>
        <p
          role="status"
          className={view.enabled ? 'settings-page__hint' : 'brief-visually-hidden'}
          data-testid="people-status"
        >
          {statusText(view, status)}
        </p>
        {view.enabled && !consentCurrent ? (
          <Button
            type="button"
            disabled={saving}
            onClick={() => void save({ enabled: true, expectedRoute: view.routeFingerprint })}
          >
            Enable for this model
          </Button>
        ) : null}
        {canRetry || status?.run === 'failed' || status?.run === 'interrupted' ? (
          <Button
            variant="ghost"
            type="button"
            disabled={!canRetry && !(status?.run === 'failed' || status?.run === 'interrupted')}
            onClick={() =>
              void brief()
                .retryContactGroupSuggestions()
                .then(
                  (result) => {
                    if (!result.started) setProblem('Retry is not available right now.');
                  },
                  () => setProblem('Retry could not start.'),
                )
            }
          >
            Retry
          </Button>
        ) : null}
        {problem ? (
          <p role="alert" className="settings-page__hint">
            {problem}
          </p>
        ) : null}
      </section>
      <section className="settings-page__section" aria-labelledby={`${id}-instructions`}>
        <h3 id={`${id}-instructions`} className="settings-page__connector-name">
          Grouping instructions
        </h3>
        <p className="settings-page__hint">
          How Brief should interpret conversations into groups. These are separate from your Ask instructions and cannot
          widen what is analyzed.
        </p>
        <label className="brief-visually-hidden" htmlFor={`${id}-prompt`}>
          Grouping instructions
        </label>
        <textarea
          id={`${id}-prompt`}
          className="settings-page__ai-prompt"
          rows={5}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          data-testid="people-instructions"
        />
        {instructionsProblem ? (
          <p role="alert" className="settings-page__hint" data-testid="people-instructions-problem">
            {instructionsProblem}
          </p>
        ) : null}
        <div className="settings-page__ai-key">
          <Button
            variant="secondary"
            type="button"
            disabled={saving}
            onClick={() => setDraft(view.defaultInstructions)}
          >
            Reset to default
          </Button>
          <Button
            type="button"
            disabled={saving || draft === view.instructions}
            onClick={() => {
              if (!draft.trim()) {
                setInstructionsProblem('Enter grouping instructions, or Reset to default.');
                return;
              }
              void save({ instructions: draft });
            }}
          >
            Save
          </Button>
        </div>
        {view.instructionsRevision > 0 && draft === view.instructions ? (
          <p className="settings-page__hint">Saved. Older suggestions are marked as based on previous instructions.</p>
        ) : null}
      </section>
    </>
  );
}
