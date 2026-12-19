import { Button, IconButton } from '../ui/button';
/**
 * Ask's question box, shared by Ask's page and the Contact pane (D145): Enter sends on the displayed branch,
 * Shift+Enter starts a new line, and while an answer streams the box keeps typing but offers Stop instead of Ask. Its
 * caption names the model, with "About this model" saying where its records go (refine-contact-ask-presentation D4); a
 * cloud backend without its key, or an Ollama that cannot answer, shows its guidance instead and blocks only sending
 * (REV-24, simplify-ai-provider-settings D10).
 */

import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../ui/Icon.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip.js';
import {
  ASK_KEY_MISSING_TEXT,
  type AskBackendId,
  type AskBackendReadiness,
  type KeyedAskBackendId,
} from '../../../../shared/web/askBackends.js';
import { ASK_SETTINGS_HREF, isAskRefusalText } from '../../lib/askRefusals.js';
import { useInlineMention } from '../InlineMention.js';
import type { DraftContact } from '../../lib/contactMention.js';
import { useOllamaCatalog } from '../../lib/useAskReadiness.js';
import { newestOllamaModel, OLLAMA_ASK_BLOCKED_TEXT, type OllamaCatalog } from '../../../../shared/web/ollama.js';
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_LLMAPI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  type LlmSettings,
} from '../../../../shared/web/types.js';

/**
 * What the question box says about where a question goes (refine-contact-ask-presentation D4): ready, it shows the
 * model chosen in Settings (a null model is the backend's default) and, behind "About this model", where the records
 * the model reads are sent. A cloud backend without its key cannot answer (REV-24): the box then says to save the key
 * in Settings › AI provider and is blocked until it is (a save updates the readiness with no restart, self-contained-mac-install
 * D3). Ollama that is not running, too old, or has no model that can use tools is blocked the same way, with the same
 * copy main's refusal uses (simplify-ai-provider-settings D10); running, it names the saved model or the newest one
 * that can use tools. Unknown readiness or an unknown catalog never blocks; main's refusal stays the authority. Unknown
 * settings, or Ollama with no saved model and an unknown catalog, say nothing (null).
 */
export type ComposerCaption = { blocked: true; text: string } | { blocked: false; model: string; detail: string };

/** Where the records a backend's model reads go: the "About this model" tooltip, before ASK_COPY.changeModel. */
const MODEL_DESTINATION: Record<AskBackendId, string> = {
  anthropic: 'Records Claude reads are sent to Anthropic.',
  llmapi: "Records the model reads are sent to llmapi.ai and the model's provider.",
  openrouter: "Records the model reads are sent to OpenRouter and the model's provider.",
  openai: 'Records the model reads are sent to OpenAI.',
  ollama: 'Records the model reads stay on this Mac.',
};

const DEFAULT_MODEL: Record<KeyedAskBackendId, string> = {
  anthropic: DEFAULT_ANTHROPIC_MODEL,
  llmapi: DEFAULT_LLMAPI_MODEL,
  openrouter: DEFAULT_OPENROUTER_MODEL,
  openai: DEFAULT_OPENAI_MODEL,
};

export function composerCaption(
  settings: LlmSettings | null,
  readiness: Pick<AskBackendReadiness, KeyedAskBackendId> | null,
  ollama: OllamaCatalog | null = null,
): ComposerCaption | null {
  if (!settings) return null;
  const { backend, models } = settings.ask;
  let model: string | null;
  if (backend === 'ollama') {
    if (ollama !== null && ollama.state !== 'running')
      return { text: OLLAMA_ASK_BLOCKED_TEXT[ollama.state], blocked: true };
    // The model main picks when none is saved (D4); unknown until the catalog is read.
    model = models.ollama ?? (ollama === null ? null : newestOllamaModel(ollama.ask));
    if (model === null) return null;
  } else {
    if (readiness !== null && !readiness[backend]) return { text: ASK_KEY_MISSING_TEXT[backend], blocked: true };
    model = models[backend] ?? DEFAULT_MODEL[backend];
  }
  return { blocked: false, model, detail: `${MODEL_DESTINATION[backend]} ${ASK_COPY.changeModel}` };
}

export const ASK_COPY = {
  modelInfo: 'About this model',
  changeModel: 'Change the model in Settings.',
  placeholder: 'e.g. What should I follow up on?',
  followUp: 'Ask a follow-up…',
  stop: 'Stop',
  send: 'Ask',
  sending: 'Asking…',
  emptyChat:
    'Ask a question. Brief looks through your records with the model you chose in Settings, and shows what it read.',
  scope: "Ask reads every connected source; the Chat source and account you pick don't limit it.",
} as const;

export interface AskComposerProps {
  value: string;
  onChange: (value: string, contact?: DraftContact | null) => void;
  contact?: DraftContact | undefined;
  onSend: () => void;
  /** Stops the streaming answer; shown in place of Ask while `streaming`. */
  onStop: () => void;
  streaming: boolean;
  /** A send on its way: the Ask button waits. */
  busy: boolean;
  readiness: AskBackendReadiness | null;
  placeholder: string;
  focusOnOpen?: boolean;
  focusOnEmpty?: boolean;
  /** The session's last error, shown under the box with Settings for a refusal. */
  error: string | null;
}

export function AskComposer({
  value,
  onChange,
  contact,
  onSend,
  onStop,
  streaming,
  busy,
  readiness,
  placeholder,
  focusOnOpen = false,
  focusOnEmpty = false,
  error,
}: AskComposerProps): JSX.Element {
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  // The chip stays where @ was typed and wraps with the question (inline-contact-mention-pill).
  const mention = useInlineMention({
    field: input,
    value,
    contact,
    isComposing: () => composing.current,
    onChange: (next, selected) => onChange(next, selected),
  });
  const picker = mention.picker;
  useEffect(() => {
    if (focusOnOpen) input.current?.focus({ preventScroll: true });
  }, [focusOnOpen]);
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  useEffect(() => {
    let live = true;
    // The caption is a courtesy: a failed read leaves it empty.
    void Promise.resolve()
      .then(() => brief().getLlmSettings())
      .then((next) => {
        if (live) setSettings(next);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  // Read only while Ollama is selected, so a cloud vendor makes no local check.
  const ollama = useOllamaCatalog(settings?.ask.backend === 'ollama');
  const caption = composerCaption(settings, readiness, ollama);
  const blocked = caption?.blocked === true;
  // A blocked box keeps typing, Stop and reading; only sending waits for the key or for Ollama (REV-24).
  const sendIfReady = (): void => {
    if (blocked || busy || streaming) return;
    if (!value.trim()) {
      input.current?.focus();
      return;
    }
    onSend();
  };

  return (
    <>
      <form
        className="ask-composer"
        onSubmit={(e) => {
          e.preventDefault();
          sendIfReady();
        }}
      >
        <textarea
          ref={input}
          aria-label="Question"
          rows={2}
          value={mention.display}
          placeholder={placeholder}
          data-testid="ask-question"
          onChange={mention.onChange}
          onSelect={mention.onSelect}
          onCopy={mention.onCopy}
          onCut={mention.onCut}
          onCompositionStart={() => {
            composing.current = true;
            picker.close();
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            mention.sync(e.currentTarget);
          }}
          onBlur={picker.close}
          aria-autocomplete="list"
          aria-controls={picker.open ? picker.listId : undefined}
          aria-activedescendant={picker.activeId}
          onKeyDown={(e) => {
            // Enter sends and Shift+Enter starts a new line; nothing sends mid-composition.
            if (composing.current || e.nativeEvent.isComposing || mention.onKeyDown(e) || picker.onKeyDown(e)) return;
            if (e.key !== 'Enter' || e.shiftKey) return;
            e.preventDefault();
            sendIfReady();
          }}
        />
        {mention.overlay}
        {picker.panel}
        <div className="ask-composer__footer">
          <span className="ask-composer__caption" data-testid="ask-caption" data-blocked={blocked ? 'true' : undefined}>
            {caption === null ? null : caption.blocked ? (
              <>
                {caption.text}{' '}
                <Link to={ASK_SETTINGS_HREF} data-testid="ask-settings-link">
                  Settings
                </Link>
              </>
            ) : (
              <>
                <span className="ask-composer__model" data-testid="ask-model">
                  {caption.model}
                </span>
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="compact"
                        className="ask-composer__model-info"
                        label={ASK_COPY.modelInfo}
                        data-testid="ask-model-info"
                      >
                        <Icon name="info" size={16} />
                      </IconButton>
                    </TooltipTrigger>
                    <TooltipContent side="top" align="start" sideOffset={8}>
                      {caption.detail}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </>
            )}
          </span>
          {streaming ? (
            <Button type="button" className="ask-composer__stop" data-testid="ask-composer-stop" onClick={onStop}>
              {ASK_COPY.stop}
            </Button>
          ) : (
            <IconButton
              variant="default"
              type="submit"
              className="ask-composer__send"
              disabled={busy || blocked || (!focusOnEmpty && value.trim().length === 0)}
              data-testid="ask-send"
              label={busy ? ASK_COPY.sending : ASK_COPY.send}
              title={busy ? ASK_COPY.sending : ASK_COPY.send}
            >
              <Icon name={busy ? 'more_horiz' : 'arrow_upward'} size={20} />
            </IconButton>
          )}
        </div>
      </form>

      {error !== null && (
        <p role="alert" className="ask-error" data-testid="ask-error">
          {error}
          {isAskRefusalText(error) ? (
            <>
              {' '}
              <Link to={ASK_SETTINGS_HREF}>Settings</Link>
            </>
          ) : null}
        </p>
      )}
    </>
  );
}
