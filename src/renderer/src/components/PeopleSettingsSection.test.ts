// @vitest-environment jsdom
/** Settings › People (refresh-people-and-suggest-groups D3): enablement, the grouping prompt, status and Retry. */
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { setBriefForTests } from '../lib/brief.js';
import { PeopleSettingsSection, disclosureText, statusText } from './PeopleSettingsSection';
import type { GroupSuggestionSettingsView, GroupSuggestionStatus } from '../../../shared/web/contactGroupSuggestions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const view = (over: Partial<GroupSuggestionSettingsView> = {}): GroupSuggestionSettingsView => ({
  enabled: false,
  instructions: 'Default prompt',
  instructionsRevision: 0,
  consentedRoute: null,
  generation: 0,
  defaultInstructions: 'Default prompt',
  backend: 'anthropic',
  modelId: 'claude-x',
  routeFingerprint: 'anthropic:claude-x',
  ...over,
});
const status = (over: Partial<GroupSuggestionStatus> = {}): GroupSuggestionStatus => ({
  enabled: false,
  readiness: 'off',
  run: 'idle',
  failure: null,
  paused: false,
  lastRunAt: null,
  nextRunAt: null,
  coverage: null,
  backend: 'anthropic',
  modelId: 'claude-x',
  ...over,
});

async function mount(api: Record<string, unknown>) {
  setBriefForTests({ onContactGroupSuggestionStatus: () => () => {}, ...api });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(React.createElement(MemoryRouter, null, React.createElement(PeopleSettingsSection))),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
}
const q = <T extends Element = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
async function typeInto(el: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;

it('discloses the selected backend before enabling, and enables through main', async () => {
  const save = vi.fn(async (patch: { enabled?: boolean }) =>
    view({ enabled: patch.enabled === true, consentedRoute: 'anthropic:claude-x' }),
  );
  await mount({
    getGroupSuggestionSettings: vi.fn(async () =>
      view({ backend: 'llmapi', modelId: 'gpt-x', routeFingerprint: 'llmapi:gpt-x' }),
    ),
    getContactGroupSuggestionStatus: vi.fn(async () => status()),
    saveGroupSuggestionSettings: save,
  });
  expect(q('people-disclosure')!.textContent).toContain('llmapi.ai');
  expect(q('people-disclosure')!.textContent).toContain('gpt-x');
  await act(async () => q<HTMLInputElement>('people-suggestions-enabled')!.click());
  expect(save).toHaveBeenCalledWith({ enabled: true, expectedRoute: 'llmapi:gpt-x' });
});

it('refuses a blank prompt locally, resets the draft before Save, and keeps the draft when a save fails', async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error('ipc-failed'))
    .mockImplementation(async (patch: { instructions?: string }) => view({ instructions: patch.instructions ?? 'x' }));
  await mount({
    getGroupSuggestionSettings: vi.fn(async () => view({ instructions: 'Family first', instructionsRevision: 2 })),
    getContactGroupSuggestionStatus: vi.fn(async () => status()),
    saveGroupSuggestionSettings: save,
  });
  const area = q<HTMLTextAreaElement>('people-instructions')!;
  await typeInto(area, '   ');
  await act(async () => button('Save').click());
  expect(save).not.toHaveBeenCalled();
  expect(q('people-instructions-problem')!.textContent).toContain('Enter grouping instructions');
  // Reset edits the draft only.
  await act(async () => button('Reset to default').click());
  expect(q<HTMLTextAreaElement>('people-instructions')!.value).toBe('Default prompt');
  expect(save).not.toHaveBeenCalled();
  await typeInto(q<HTMLTextAreaElement>('people-instructions')!, 'Projects and family');
  await act(async () => button('Save').click());
  for (let i = 0; i < 2; i++) await act(async () => {});
  expect(q('people-instructions-problem')!.textContent).toContain('could not be saved');
  // The raw message of the refused call never shows.
  expect(q('people-instructions-problem')!.textContent).not.toContain('ipc-failed');
  expect(q<HTMLTextAreaElement>('people-instructions')!.value).toBe('Projects and family');
  // Saving while disabled saves the prompt and does not enable.
  await act(async () => button('Save').click());
  for (let i = 0; i < 2; i++) await act(async () => {});
  expect(save).toHaveBeenLastCalledWith({ instructions: 'Projects and family' });
  expect(q<HTMLInputElement>('people-suggestions-enabled')!.checked).toBe(false);
});

it('pauses for a changed model, reports a missing key or an Ollama that is not running, and retries only on request', async () => {
  const retry = vi.fn(async () => ({ started: true }));
  await mount({
    getGroupSuggestionSettings: vi.fn(async () =>
      view({ enabled: true, consentedRoute: 'anthropic:old', routeFingerprint: 'anthropic:claude-x' }),
    ),
    getContactGroupSuggestionStatus: vi.fn(async () => status({ enabled: true, readiness: 'consent-required' })),
    saveGroupSuggestionSettings: vi.fn(async () => view({ enabled: true, consentedRoute: 'anthropic:claude-x' })),
    retryContactGroupSuggestions: retry,
  });
  expect(q('people-status')!.textContent).toContain('Paused');
  expect(button('Enable for this model')).toBeDefined();
  expect(retry).not.toHaveBeenCalled();
  act(() => root!.unmount());
  host.remove();
  await mount({
    getGroupSuggestionSettings: vi.fn(async () => view({ enabled: true, consentedRoute: 'anthropic:claude-x' })),
    getContactGroupSuggestionStatus: vi.fn(async () => status({ enabled: true, readiness: 'missing-key' })),
    retryContactGroupSuggestions: retry,
  });
  expect(q('people-status')!.textContent).toContain('key');
  act(() => root!.unmount());
  host.remove();
  await mount({
    getGroupSuggestionSettings: vi.fn(async () =>
      view({
        enabled: true,
        backend: 'ollama',
        modelId: null,
        consentedRoute: 'ollama:default',
        routeFingerprint: 'ollama:default',
      }),
    ),
    getContactGroupSuggestionStatus: vi.fn(async () =>
      status({
        enabled: true,
        readiness: 'ready',
        run: 'failed',
        failure: 'provider-error',
        paused: true,
        backend: 'ollama',
      }),
    ),
    retryContactGroupSuggestions: retry,
  });
  expect(q('people-disclosure')!.textContent).toContain('the Ollama on this Mac. Nothing leaves this Mac.');
  expect(q('people-status')!.textContent).toBe('The last analysis failed: Ollama is not running on this Mac.');
  expect(host.textContent).not.toMatch(/Bonsai|local model server|llama-server|llamacpp/);
  await act(async () => button('Retry').click());
  expect(retry).toHaveBeenCalledTimes(1);
});

it('names OpenAI and Anthropic as the receivers on their own providers, and points a missing key at the AI provider tab (unify-ai-provider)', () => {
  expect(disclosureText({ backend: 'openai', modelId: null })).toBe(
    'Brief sends recent conversation text automatically to OpenAI for its default model.',
  );
  expect(disclosureText({ backend: 'anthropic', modelId: 'claude-sonnet-5' })).toBe(
    'Brief sends recent conversation text automatically to Anthropic for claude-sonnet-5.',
  );
  const view = {
    enabled: true,
    backend: 'openai',
    modelId: null,
    consentedRoute: 'openai:',
    routeFingerprint: 'openai:',
  } as unknown as GroupSuggestionSettingsView;
  expect(statusText(view, { readiness: 'missing-key' } as GroupSuggestionStatus)).toBe(
    'Paused: OpenAI needs its own key. Add it on the AI provider tab.',
  );
});
