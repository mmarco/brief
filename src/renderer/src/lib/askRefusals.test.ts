import { describe, expect, it } from 'vitest';
import { ASK_KEY_MISSING_TEXT } from '../../../shared/web/askBackends.js';
import { ASK_SETTINGS_HREF, askErrorText, askRefusalOf, isAskRefusalText } from './askRefusals.js';

describe('askRefusalOf (complete-uat-ws06-ask-sessions D2)', () => {
  it('maps key refusals through Electron’s remote-method wrapping', () => {
    expect(
      askRefusalOf(
        new Error(
          "Error invoking remote method 'brief:askSend': AskBackendUnconfiguredError: ask-key-missing-anthropic",
        ),
      ),
    ).toEqual({ text: ASK_KEY_MISSING_TEXT.anthropic, settingsHref: '/settings/search-and-assistant?tab=ai-provider' });
    expect(
      askRefusalOf(new Error("Error invoking remote method 'brief:askSend': Error: ask-key-missing-llmapi")),
    ).toEqual({ text: ASK_KEY_MISSING_TEXT.llmapi, settingsHref: ASK_SETTINGS_HREF });
    expect(
      askRefusalOf(new Error("Error invoking remote method 'brief:askSend': Error: ask-key-missing-openrouter")),
    ).toEqual({ text: ASK_KEY_MISSING_TEXT.openrouter, settingsHref: ASK_SETTINGS_HREF });
    expect(
      askRefusalOf(new Error("Error invoking remote method 'brief:askSend': Error: ask-key-missing-openai")),
    ).toEqual({ text: ASK_KEY_MISSING_TEXT.openai, settingsHref: ASK_SETTINGS_HREF });
    expect(ASK_KEY_MISSING_TEXT.anthropic).toBe(
      'Claude needs its Anthropic key. Save it in Settings › AI provider, or choose another provider.',
    );
    expect(ASK_KEY_MISSING_TEXT.llmapi).toBe(
      'LLM API needs its LLM API key. Save it in Settings › AI provider, or choose another provider.',
    );
    expect(ASK_KEY_MISSING_TEXT.openrouter).toContain('Save it in Settings');
    // Saved keys take effect without a restart.
    for (const text of Object.values(ASK_KEY_MISSING_TEXT)) expect(text).not.toMatch(/restart|\.env/);
  });

  it('returns null for other errors', () => {
    expect(askRefusalOf(new Error('This chat is still answering'))).toBeNull();
    expect(askRefusalOf(new Error('ask-key-missing-codex'))).toBeNull();
    expect(askRefusalOf('ask-key-missing-anthropic as plain text')).toBeNull();
  });

  it('askErrorText gives the refusal copy or the error’s own message', () => {
    expect(askErrorText(new Error('Error: ask-key-missing-llmapi'))).toBe(ASK_KEY_MISSING_TEXT.llmapi);
    expect(askErrorText(new Error('DB not open'))).toBe('DB not open');
    expect(askErrorText('plain')).toBe('plain');
  });

  it('isAskRefusalText recognises only the refusal copy', () => {
    expect(isAskRefusalText(ASK_KEY_MISSING_TEXT.anthropic)).toBe(true);
    expect(isAskRefusalText(ASK_KEY_MISSING_TEXT.openrouter)).toBe(true);
    expect(
      isAskRefusalText('OpenRouter needs OPENROUTER_API_KEY. Set it in Brief’s environment and restart Brief.'),
    ).toBe(true);
    // An answer saved as an error by an earlier version keeps its Settings link.
    expect(
      isAskRefusalText('LLM API needs its LLM API key. Save it in Settings › Ask, or choose another backend.'),
    ).toBe(true);
    expect(
      isAskRefusalText(
        "LLM API can't answer: LLMAPI_API_KEY isn't set. Add it to .env and restart Brief, or choose another backend in Settings.",
      ),
    ).toBe(true);
    expect(isAskRefusalText('DB not open')).toBe(false);
    expect(isAskRefusalText(null)).toBe(false);
  });
});
