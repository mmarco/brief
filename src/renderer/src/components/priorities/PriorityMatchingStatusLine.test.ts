// @vitest-environment jsdom
// Value: protects=the matcher status line of the Priorities page (add-inbox-priorities task 5.5, spec "Matching stays
// inside the provider's limits and reports its state", scenarios "A long edit run", "Key refused" and "Offline"): one
// quiet line per state, the counts with locale grouping, a link to Settings › AI provider where the user can repair the state,
// no visible line for idle or before the first answer, and one polite announcement per state, not one per count,
// from a live region that stays mounted (also while idle, empty) so the first state after idle is announced;
// fails_when=a state shows the wrong text or no link, idle or a missing status draws a visible line, the live region
// is mounted only with its first text, or a count change changes the announced text
import { afterEach, beforeEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PriorityMatchingStatusLine } from './PriorityMatchingStatusLine';
import type { PriorityMatchingStatus } from '../../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(status: PriorityMatchingStatus | null): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { future: { v7_startTransition: true, v7_relativeSplatPath: true } },
        React.createElement(PriorityMatchingStatusLine, { status }),
      ),
    ),
  );
}
const line = (): HTMLElement | null => host.querySelector('.brief-priorities__status');
const live = (): HTMLElement | null => host.querySelector('[role="status"]');
/** The visible sentence: the line's text without the visually hidden announcement. */
const shown = (): string => line()!.querySelector('.brief-priorities__status-text')!.textContent ?? '';
const link = (): HTMLAnchorElement | null => line()!.querySelector('a');

it('matching shows the two counts with locale grouping', async () => {
  await render({ state: 'matching', done: 120, total: 1166 });
  expect(shown()).toBe('Matching 120 of 1,166 messages');
  expect(link()).toBeNull();
  expect(live()!.getAttribute('role')).toBe('status');
  expect(live()!.className).toBe('brief-visually-hidden');
  expect(live()!.hasAttribute('aria-live')).toBe(false);
});

it('matching announces the state once, and a count change does not change the announced text', async () => {
  await render({ state: 'matching', done: 120, total: 1166 });
  const region = live()!;
  const announced = region.textContent;
  expect(announced).toBe('Matching messages to your priorities.');
  expect(announced).not.toMatch(/\d/);
  // The counts are not inside the live region.
  const counts = line()!.querySelector('.brief-priorities__status-text')!;
  expect(region.contains(counts)).toBe(false);
  expect(counts.getAttribute('aria-hidden')).toBeNull();
  await render({ state: 'matching', done: 121, total: 1166 });
  await render({ state: 'matching', done: 500, total: 1200 });
  expect(shown()).toBe('Matching 500 of 1,200 messages');
  expect(live()).toBe(region);
  expect(region.textContent).toBe(announced);
});

// The ranking stage is named "Shortlist model" in Settings (simplify-ai-provider-settings), so the line uses that name.
it('ranking limit names the shortlist model and links to Settings', async () => {
  await render({ state: 'ranking-limit' });
  expect(shown()).toBe('The Shortlist model cannot rank this many messages in one run.');
  expect(link()).not.toBeNull();
});

it('changes the announced text when the state changes', async () => {
  await render({ state: 'matching', done: 1, total: 2 });
  const region = live()!;
  await render({ state: 'paused' });
  expect(live()).toBe(region);
  expect(region.textContent).toBe(shown());
});

it('no-key shows no line and announces nothing: the page shows its description there', async () => {
  await render({ state: 'no-key' });
  expect(line()).toBeNull();
  expect(live()!.textContent).toBe('');
});

const MATCHING_HREF = '/settings/search-and-assistant?tab=ai-provider&section=matching';

it('off says that priority matching is off and links to the matching section of Settings › AI provider', async () => {
  await render({ state: 'off' });
  expect(shown()).toBe('Priority matching is off.');
  expect(link()!.getAttribute('href')).toBe(MATCHING_HREF);
  expect(link()!.textContent).toBe('Settings › AI provider');
  expect(live()!.textContent).toBe('Priority matching is off.');
});

it('reads a sentence that the live region holds once: the visible copy is hidden from assistive technology', async () => {
  await render({ state: 'off' });
  expect(line()!.querySelector('.brief-priorities__status-text')!.getAttribute('aria-hidden')).toBe('true');
  expect(link()!.closest('[aria-hidden]')).toBeNull();
});

it('key-refused says that the provider refused its key and links to Settings › AI provider', async () => {
  await render({ state: 'key-refused', provider: 'llmapi' });
  expect(shown()).toBe('llmapi.ai refused the LLM API key.');
  expect(link()!.getAttribute('href')).toBe(MATCHING_HREF);
  expect(link()!.textContent).toBe('Settings › AI provider');
  expect(live()!.textContent).toBe('llmapi.ai refused the LLM API key.');
  await render({ state: 'key-refused', provider: 'openai' });
  expect(shown()).toBe('OpenAI refused the OpenAI key.');
});

// Value: protects=inbox-priorities "Anthropic is the provider" (unify-ai-provider 7.3): the page says that matching is
// off because the provider has no decision models, and links to the fix; fails_when=no line, no link, or another name
it('unavailable on anthropic says that the provider has no decision models, with the Settings link', async () => {
  await render({ state: 'unavailable', provider: 'anthropic' });
  expect(shown()).toBe('Matching is off: Anthropic has no decision models.');
  expect(link()!.getAttribute('href')).toBe(MATCHING_HREF);
  expect(link()!.textContent).toBe('Settings › AI provider');
  expect(live()!.textContent).toBe('Matching is off: Anthropic has no decision models.');
});

// Value: protects=inbox-priorities "Ollama stops during a run" and the design copy (simplify-ai-provider-settings 6.3):
// on Ollama with no Matching model to use (Ollama not running and none saved), Priorities and Prioritized Inbox say
// that matching waits for Ollama, with the Settings link where Open Ollama is; fails_when=the line says "unavailable",
// "no decision models", "Not available" or names Bonsai; seam=PriorityMatchingStatusLine
it('ollama unavailable says matching waits until Ollama is running', async () => {
  await render({ state: 'unavailable', provider: 'ollama' });
  expect(shown()).toBe('Matching waits until Ollama is running.');
  expect(live()!.textContent).toBe('Matching waits until Ollama is running.');
  expect(link()!.getAttribute('href')).toBe(MATCHING_HREF);
  expect(host.textContent).not.toMatch(/unavailable|no decision models|Not available|Bonsai/i);
});

// Value: protects=inbox-priorities "No ranking status without a shortlist" (simplify-ai-provider-settings 6.3): a run on
// Claude goes straight to the matching counts, and no state it reports draws ranking text; fails_when=a Claude run shows
// "Ranking" or the reranker limit; seam=PriorityMatchingStatusLine over the statuses a one-stage run reports
it('claude run shows matching counts and no ranking text', async () => {
  const run: PriorityMatchingStatus[] = [
    { state: 'idle' },
    { state: 'matching', done: 0, total: 80 },
    { state: 'matching', done: 3, total: 80 },
    { state: 'paused' },
    { state: 'matching', done: 80, total: 80 },
    { state: 'key-refused', provider: 'anthropic' },
  ];
  const seen: string[] = [];
  for (const status of run) {
    await render(status);
    seen.push(host.textContent ?? '');
  }
  expect(seen[2]).toContain('Matching 3 of 80 messages');
  expect(seen.join(' ')).not.toMatch(/Ranking|rerank|rank this many/i);
});

it('paused says that matching is paused and continues, names no cause and has no link', async () => {
  await render({ state: 'paused' });
  expect(shown()).toBe('Matching is paused. It continues on its own.');
  expect(link()).toBeNull();
  expect(live()!.textContent).toBe('Matching is paused. It continues on its own.');
});

it.each([
  ['idle', { state: 'idle' } as PriorityMatchingStatus],
  ['no status yet', null],
])('%s shows no visible line and keeps an empty live region', async (_name, status) => {
  await render(status);
  expect(line()).toBeNull();
  expect(host.textContent).toBe('');
  const region = live()!;
  expect(region.className).toBe('brief-visually-hidden');
  expect(region.textContent).toBe('');
  expect(host.children).toHaveLength(1);
});

it.each([
  ['idle', { state: 'idle' } as PriorityMatchingStatus],
  ['no status yet', null],
])('fills the live region that was already mounted when the state leaves %s', async (_name, status) => {
  await render(status);
  const region = live()!;
  await render({ state: 'matching', done: 0, total: 1166 });
  expect(live()).toBe(region);
  expect(region.textContent).toBe('Matching messages to your priorities.');
  await render({ state: 'idle' });
  expect(live()).toBe(region);
  expect(region.textContent).toBe('');
  expect(line()).toBeNull();
});

it('says one message in the singular', async () => {
  await render({ state: 'matching', done: 0, total: 1 });
  expect(shown()).toBe('Matching 0 of 1 message');
});
