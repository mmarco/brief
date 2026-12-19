// @vitest-environment jsdom
/**
 * One answer: citation chips, the model label, and the state notes (§4.3).
 *
 * The chip set is what the prompt actually carried, so a cited id that was
 * never sent must render as text, not as a link to someone else's row.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ANSWER_COPY, AnswerMessage, routeLabel } from './AnswerMessage.js';
import { ToolActivityChoicesProvider } from './AnswerPresentation.js';
import type { ChatMessage, ChatToolCall, ContextItem } from '../../../../shared/web/types.js';
import { OLLAMA_NOT_RUNNING } from '../../../../shared/web/ollama.js';

const h = React.createElement;
const NOW = Date.UTC(2026, 8, 15, 12, 0);

let container: HTMLDivElement;
let root: Root;

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'a-1',
    chatId: 'chat-1',
    parentId: 'u-1',
    siblingIndex: 0,
    siblingCount: 1,
    role: 'assistant',
    content: '',
    status: 'complete',
    finish: 'stop',
    error: null,
    provider: 'anthropic',
    modelId: 'claude-sonnet-5',
    tier: 1,
    downgradeReason: null,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    citationsRemoved: false,
    notice: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const titles = new Map([['content:gmail:18f3a9', 'Q3 launch sync']]);

function mount(
  msg: ChatMessage,
  noSources = false,
  hrefById?: ReadonlyMap<string, string>,
  extra: Record<string, unknown> = {},
): {
  onStop: ReturnType<typeof vi.fn>;
  onRegenerate: ReturnType<typeof vi.fn>;
  onCopy: ReturnType<typeof vi.fn>;
} {
  const onStop = vi.fn();
  const onRegenerate = vi.fn();
  const onCopy = vi.fn();
  act(() => {
    root.render(
      h(
        MemoryRouter,
        null,
        h(AnswerMessage, {
          message: msg,
          titleById: titles,
          ...(hrefById ? { hrefById } : {}),
          noSources,
          onStop,
          onRegenerate,
          onCopy,
          ...extra,
        }),
      ),
    );
  });
  return { onStop, onRegenerate, onCopy };
}

const testId = (id: string): HTMLElement | null => container.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe('routeLabel', () => {
  it('names the model and tier', () => {
    expect(routeLabel(message())).toBe('claude-sonnet-5 · Tier 1');
  });

  it('adds the reason when the router used something else', () => {
    expect(routeLabel(message({ modelId: 'llama3.1:8b', tier: 0, provider: 'local', downgradeReason: 'no-key' }))).toBe(
      'llama3.1:8b · Tier 0 · no API key',
    );
    expect(
      routeLabel(message({ modelId: 'gemini-3.8-flash', tier: 1, provider: 'llmapi', downgradeReason: null })),
    ).toBe('gemini-3.8-flash · Tier 1');
    expect(routeLabel(message({ modelId: 'llama3.1:8b', tier: 0, downgradeReason: 'personal-local' }))).toBe(
      'llama3.1:8b · Tier 0 · personal content stays on this Mac',
    );
  });

  it('says nothing before a model has answered', () => {
    expect(routeLabel(message({ modelId: null, tier: null }))).toBeNull();
  });
});

describe('AnswerMessage', () => {
  it('offers a profile on an exact selected Contact tag in a streaming and saved answer', () => {
    const contact = { id: 'c-ana', displayName: 'Ana Lopez' };
    const content = 'Ask @Ana Lopez. **@Ana Lopez** agreed. `@Ana Lopez` and [@Ana Lopez](https://example.com).';
    mount(message({ content, status: 'streaming', finish: null }), false, undefined, { contacts: [contact] });
    expect(container.querySelectorAll('[data-contact-profile-trigger="c-ana"]')).toHaveLength(2);
    expect(container.querySelector('code')?.closest('[data-contact-profile-trigger]')).toBeNull();
    expect(container.querySelector('.markdown-link')?.closest('[data-contact-profile-trigger]')).toBeNull();
    mount(message({ content }), false, undefined, { contacts: [contact] });
    expect(container.querySelectorAll('[data-contact-profile-trigger="c-ana"]')).toHaveLength(2);
  });

  it('keeps unsupported and ambiguous names as inert Markdown', () => {
    mount(message({ content: '@Ana Lopez and @Ana, plus Ana Lopez.' }), false, undefined, {
      contacts: [
        { id: 'c-ana', displayName: 'Ana Lopez' },
        { id: 'c-other', displayName: 'Ana Lopez' },
      ],
    });
    expect(container.querySelector('[data-contact-profile-trigger]')).toBeNull();
    expect(container.textContent).toContain('@Ana Lopez and @Ana, plus Ana Lopez.');
  });

  it('keeps citations beside a grounded tag and leaves partial stream text inert', () => {
    const contacts = [{ id: 'c-ana', displayName: 'Ana Lopez' }];
    mount(message({ content: '@Ana Lo', status: 'streaming', finish: null }), false, undefined, { contacts });
    expect(container.querySelector('[data-contact-profile-trigger]')).toBeNull();
    mount(message({ content: '@Ana Lopez said so {{cite:content:gmail:18f3a9}}.' }), false, undefined, { contacts });
    expect(container.querySelector('[data-contact-profile-trigger="c-ana"]')).not.toBeNull();
    expect(container.querySelector('a.citation-chip')?.getAttribute('title')).toBe('Q3 launch sync');
  });

  it('turns a cited id it was sent into a numbered chip linking to that source without a second sources list', () => {
    mount(message({ content: 'Anna moved it {{cite:content:gmail:18f3a9}}.' }));
    const link = container.querySelector('a.citation-chip');
    expect(link?.querySelector('.citation-chip__number')?.textContent).toBe('1');
    expect(link?.getAttribute('title')).toBe('Q3 launch sync');
    expect(testId('ask-answer-sources')).toBeNull();
    // MemoryRouter renders plain paths; the app's HashRouter adds the '#'.
    expect(link?.getAttribute('href')).toBe('/content/gmail%3A18f3a9');
    expect(container.textContent).toContain('Anna moved it');
  });
  it('opens the saved copy for a persisted citation, independent of the live source', () => {
    mount(
      message({ content: 'See {{cite:content:gmail:18f3a9}}.' }),
      false,
      new Map([['content:gmail:18f3a9', '/ask/chat-1/sources/item-1']]),
    );
    expect(container.querySelector('a.citation-chip')?.getAttribute('href')).toBe('/ask/chat-1/sources/item-1');
  });

  it('keeps the inline citation without a trailing list in the Assistant dock', () => {
    mount(message({ content: 'See {{cite:content:gmail:18f3a9}}.' }), false, undefined, { variant: 'dock' });
    expect(container.querySelector('a.citation-chip')?.getAttribute('aria-label')).toBe('Source 1: Q3 launch sync');
    expect(testId('ask-answer-sources')).toBeNull();
  });

  it('leaves a cited id that was never sent as plain text', () => {
    mount(message({ content: 'See {{cite:content:gmail:invented}}.' }));
    expect(container.querySelector('a.citation-chip')).toBeNull();
    expect(container.textContent).toContain('{{cite:content:gmail:invented}}');
  });

  it('hides a half-received placeholder while streaming', () => {
    mount(message({ status: 'streaming', finish: null, content: 'Anna said {{cite:content:gm' }));
    expect(container.textContent).toContain('Anna said');
    expect(container.textContent).not.toContain('{{cite:');
  });

  it('shows Stop while streaming, and Copy plus Regenerate once finished', () => {
    const streaming = mount(message({ status: 'streaming', finish: null, content: 'partial' }));
    expect(testId('ask-stop')).toBeTruthy();
    act(() => {
      testId('ask-stop')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(streaming.onStop).toHaveBeenCalled();

    mount(message({ content: 'done' }));
    expect(testId('ask-copy')).toBeTruthy();
    expect(testId('ask-regenerate')!.textContent).toBe(ANSWER_COPY.regenerate);
  });

  it('offers Retry rather than Regenerate after a failure, and shows the provider message', () => {
    mount(message({ status: 'error', finish: null, error: 'anthropic 529: overloaded', content: '' }));
    expect(testId('ask-answer-error')!.textContent).toBe('anthropic 529: overloaded');
    expect(testId('ask-regenerate')!.textContent).toBe(ANSWER_COPY.retry);
  });

  // Value: protects=D10 "Ask with no answering Ollama fails ... with 'Ollama is not running on this Mac' and Retry";
  // fails_when=the failure hides main's text or offers Regenerate; why_new=characterization for the Ollama vendor
  it('an answer that failed because Ollama stopped shows its text and Retry', () => {
    mount(message({ status: 'error', finish: null, error: OLLAMA_NOT_RUNNING, content: '', provider: 'local' }));
    expect(testId('ask-answer-error')!.textContent).toBe('Ollama is not running on this Mac');
    expect(testId('ask-regenerate')!.textContent).toBe(ANSWER_COPY.retry);
  });

  it('labels a cut-off answer, removed citations, and an answer with no sources', () => {
    mount(message({ finish: 'length', citationsRemoved: true, content: 'text' }), true);
    expect(testId('ask-answer-cut-off')!.textContent).toBe(ANSWER_COPY.cutOff);
    expect(testId('ask-answer-citations-removed')!.textContent).toBe(ANSWER_COPY.citationsRemoved);
    expect(testId('ask-answer-no-sources')!.textContent).toBe(ANSWER_COPY.noSources);
  });

  it('marks a stopped and an interrupted answer', () => {
    mount(message({ status: 'cancelled', finish: null, content: 'half' }));
    expect(container.textContent).toContain(ANSWER_COPY.stopped);
    mount(message({ status: 'interrupted', finish: null, content: 'half' }));
    expect(container.textContent).toContain(ANSWER_COPY.interrupted);
  });

  it('numbers chips by first appearance and reuses the number for a repeat', () => {
    const two = new Map([...titles, ['content:imessage:9', 'Lunch?']]);
    act(() => {
      root.render(
        h(
          MemoryRouter,
          null,
          h(AnswerMessage, {
            message: message({
              content: 'A {{cite:content:imessage:9}} B {{cite:content:gmail:18f3a9}} C {{cite:content:imessage:9}}',
            }),
            titleById: two,
            noSources: false,
            onStop: vi.fn(),
            onRegenerate: vi.fn(),
            onCopy: vi.fn(),
          }),
        ),
      );
    });
    expect([...container.querySelectorAll('.citation-chip__number')].map((c) => c.textContent)).toEqual([
      '1',
      '2',
      '1',
    ]);
    expect(testId('ask-answer-sources')).toBeNull();
  });

  it('renders saved Markdown structure while keeping citation numbering across blocks', () => {
    const two = new Map([...titles, ['content:imessage:9', 'Lunch?']]);
    act(() => {
      root.render(
        h(
          MemoryRouter,
          null,
          h(AnswerMessage, {
            message: message({
              content:
                '## Real conversations\n\n**Anna** wrote {{cite:content:gmail:18f3a9}}.\n\n- First note {{cite:content:imessage:9}}\n- Follow-up {{cite:content:gmail:18f3a9}}',
            }),
            titleById: two,
            noSources: false,
            onStop: vi.fn(),
            onRegenerate: vi.fn(),
            onCopy: vi.fn(),
          }),
        ),
      );
    });
    expect(container.querySelector('.ask-answer__text h2')?.textContent).toBe('Real conversations');
    expect(container.querySelector('.ask-answer__text strong')?.textContent).toBe('Anna');
    expect(container.querySelectorAll('.ask-answer__text ul li')).toHaveLength(2);
    expect([...container.querySelectorAll('.citation-chip__number')].map((chip) => chip.textContent)).toEqual([
      '1',
      '2',
      '1',
    ]);
  });

  it('shows the tool calls it made, collapsed, and the tool-limit note', () => {
    const call: ChatToolCall = {
      id: 't1',
      messageId: 'a-1',
      seq: 0,
      name: 'search',
      arguments: { query: 'Lisbon' },
      status: 'ok',
      error: null,
      resultText: '{"records":[{"id":"gmail:18f3a9"}]}',
      recordIds: ['gmail:18f3a9'],
      startedAt: NOW,
      finishedAt: NOW,
    };
    mount(message({ content: 'ok', notice: 'tool-limit' }), false, undefined, {
      toolCalls: [call],
      recordTitle: () => 'Q3 launch sync',
      recordHref: () => '/ask/chat-1/sources/i1',
    });
    const toggle = testId('ask-tools')?.querySelector('button.ask-answer__tools-toggle');
    expect(toggle?.querySelector('.ask-answer__tools-label')?.textContent).toBe(ANSWER_COPY.toolActivity);
    expect(toggle?.querySelector('.brief-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    const block = testId('ask-tool-0') as HTMLDetailsElement | null;
    expect(block?.open).toBe(false);
    expect(block?.textContent).toContain('Searched');
    expect(block?.textContent).toContain('“Lisbon”');
    expect(block?.textContent).toContain('1 record');
    expect(block?.querySelector('a')?.getAttribute('href')).toBe('/ask/chat-1/sources/i1');
    expect(testId('ask-answer-tool-limit')?.textContent).toBe(ANSWER_COPY.toolLimit);
  });

  it('says which records it read, per source, beside the tool activity', () => {
    const read = (source: 'gmail' | 'slack', recordId: string): ContextItem => ({
      id: `i-${recordId}`,
      chatId: 'chat-1',
      messageId: 'a-1',
      contentId: `content:${recordId}`,
      reference: { kind: 'source', source, accountId: 'acct', recordId },
      entry: {
        contentId: `content:${recordId}`,
        source,
        context: 'work',
        timestamp: NOW,
        title: null,
        threadId: null,
        bodyStatus: 'ok',
        deepLink: null,
        participants: [],
        metadataLines: [],
        topics: [],
        bodyMd: '',
      },
      origin: 'retrieval',
      attachedAt: NOW,
      sourceRemoved: false,
      toolCallId: 't1',
      sentAs: 'whole',
    });
    mount(message({ content: 'ok' }), false, undefined, {
      readItems: [read('gmail', 'g1'), read('gmail', 'g2'), read('slack', 's1')],
    });
    expect(testId('ask-answer-read')?.textContent).toBe('Read 2 Gmail messages · 1 Slack message');
  });

  it('shows no read line when the answer read nothing', () => {
    mount(message({ content: 'ok' }), false, undefined, { readItems: [] });
    expect(testId('ask-answer-read')).toBeNull();
  });

  it('offers the ‹ › switcher between sibling answers', () => {
    const onBranch = vi.fn();
    mount(message({ content: 'ok', siblingIndex: 1, siblingCount: 3 }), false, undefined, { onBranch });
    expect(testId('ask-branches')?.textContent).toContain('2/3');
    act(() => (container.querySelector(`[aria-label="${ANSWER_COPY.nextBranch}"]`) as HTMLButtonElement).click());
    act(() => (container.querySelector(`[aria-label="${ANSWER_COPY.previousBranch}"]`) as HTMLButtonElement).click());
    expect(onBranch.mock.calls).toEqual([[1], [-1]]);
  });
});

it('formats accumulated deltas and terminal partial answers without changing controls', () => {
  const prefixes = [
    '## Ready\n\n*em',
    '## Ready\n\n*emphasis*\n\n| A | B |\n| --- | --- |\n| x | {{cite:content:',
    '## Ready\n\n*emphasis*\n\n| A | B |\n| --- | --- |\n| x | {{cite:content:gmail:18f3a9}} |',
  ];
  for (const content of prefixes) {
    const controls = mount(message({ content, status: 'streaming', finish: null }));
    expect(container.querySelector('h2')?.textContent).toBe('Ready');
    expect(container.textContent).not.toContain('{{cite:');
    act(() => testId('ask-stop')!.click());
    expect(controls.onStop).toHaveBeenCalledTimes(1);
  }
  expect(container.querySelector('td .citation-chip')).toBeTruthy();
  for (const status of ['cancelled', 'interrupted', 'error'] as const) {
    mount(
      message({ content: prefixes[2]! + '\n\n{{cite:unfinished', status, error: status === 'error' ? 'failed' : null }),
    );
    expect(container.querySelector('table')).toBeTruthy();
    expect(container.textContent).toContain('{{cite:unfinished');
    expect(testId('ask-copy')).toBeTruthy();
  }
});

it('keeps HTTP labels and bare HTTPS addresses interactive in Ask', () => {
  mount(message({ content: 'See [the plan](http://example.org/plan) and https://example.org/notes' }));
  expect([...container.querySelectorAll('.markdown-link')].map((node) => node.getAttribute('title'))).toEqual([
    'http://example.org/plan',
    'https://example.org/notes',
  ]);
});

it('completes links and fenced code across accumulated streaming updates', () => {
  const start = '## Ready\n\n[Read more](';
  const linked = start + 'https://example.com)';
  const code = linked + '\n\n```ts\n  const ready = true;';
  for (const content of [start, linked, code, code + '\n```']) {
    const controls = mount(message({ content, status: 'streaming', finish: null }));
    expect(container.querySelector('h2')?.textContent).toBe('Ready');
    expect(container.textContent).toContain('Read more');
    if (content !== start) expect(container.querySelector('.markdown-link')?.textContent).toBe('Read more');
    if (content.startsWith(code))
      expect(container.querySelector('pre code')?.textContent).toBe('  const ready = true;\n');
    act(() => testId('ask-stop')!.click());
    expect(controls.onStop).toHaveBeenCalledTimes(1);
  }
});

it('keeps Stop actionable throughout sustained large accumulated deltas', async () => {
  let content = '# Long answer\n\n';
  const times: number[] = [];
  for (let n = 0; n < 25; n++) {
    content += 'lorem ipsum '.repeat(400);
    const started = performance.now();
    const controls = mount(message({ status: 'streaming', finish: null, content }));
    times.push(performance.now() - started);
    act(() => testId('ask-stop')!.click());
    expect(controls.onStop).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.markdown-viewer')?.textContent?.length).toBeGreaterThan(content.length - 10);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  console.log(
    '[Markdown accumulated deltas]',
    JSON.stringify({
      updates: times.length,
      chars: content.length,
      maxRenderMs: Math.round(Math.max(...times)),
      totalRenderMs: Math.round(times.reduce((a, b) => a + b, 0)),
    }),
  );
});

// align-contact-page-with-mocks D7: a Contact's Ask pane shows answers in a quieter variant.
describe('variant', () => {
  it('the page variant attributes its answer accessibly and keeps the model line', () => {
    mount(message({ content: 'Done.' }));
    expect(container.querySelector('.brief-mark')).toBeNull();
    expect(container.querySelector('article.ask-answer')?.getAttribute('aria-label')).toBe('Brief answer');
    expect(testId('ask-answer-route')).not.toBeNull();
    expect(container.querySelector('.ask-answer__actions')?.classList.contains('ask-answer__actions--compact')).toBe(
      false,
    );
  });
  it('the pane variant has no label, drops the model line and compacts Copy and Regenerate', () => {
    mount(message({ content: 'Done.' }), false, undefined, { variant: 'pane' });
    expect(container.querySelector('.brief-mark')).toBeNull();
    expect(testId('ask-answer-route')).toBeNull();
    expect(container.querySelector('.ask-answer__actions')?.classList.contains('ask-answer__actions--compact')).toBe(
      true,
    );
    expect(testId('ask-copy')).not.toBeNull();
    expect(testId('ask-regenerate')).not.toBeNull();
  });
});

for (const variant of ['page', 'pane'] as const) {
  it(`${variant} answer actions keep native types, endpoint refusal and one callback per activation`, () => {
    const onBranch = vi.fn();
    for (const siblingIndex of [0, 1, 2]) {
      const actions = mount(message({ content: 'Done.', siblingCount: 3, siblingIndex }), false, undefined, {
        variant,
        onBranch,
      });
      const previous = container.querySelector<HTMLButtonElement>(`[aria-label="${ANSWER_COPY.previousBranch}"]`)!;
      const next = container.querySelector<HTMLButtonElement>(`[aria-label="${ANSWER_COPY.nextBranch}"]`)!;
      expect(previous.disabled).toBe(siblingIndex === 0);
      expect(next.disabled).toBe(siblingIndex === 2);
      expect(previous.textContent).toBe('‹');
      expect(next.textContent).toBe('›');
      for (const button of container.querySelectorAll<HTMLButtonElement>('.ask-answer__actions button'))
        expect(button.type).toBe('button');
      onBranch.mockClear();
      act(() => {
        previous.click();
        next.click();
        testId('ask-copy')!.click();
        testId('ask-regenerate')!.click();
      });
      expect(onBranch.mock.calls).toEqual(siblingIndex === 0 ? [[1]] : siblingIndex === 2 ? [[-1]] : [[-1], [1]]);
      expect(actions.onCopy).toHaveBeenCalledTimes(1);
      expect(actions.onRegenerate).toHaveBeenCalledTimes(1);
      expect(actions.onStop).not.toHaveBeenCalled();
      expect(testId('ask-stop')).toBeNull();
    }
  });

  it(`${variant} keeps branches refused while streaming, then offers a guarded Retry`, () => {
    const onBranch = vi.fn();
    for (let update = 0; update < 3; update++) {
      const actions = mount(
        message({ status: 'streaming', content: `Partial ${update}`, siblingCount: 3, siblingIndex: 1 }),
        false,
        undefined,
        { variant, onBranch },
      );
      expect(testId('ask-copy')).toBeNull();
      expect(testId('ask-regenerate')).toBeNull();
      act(() => {
        container.querySelectorAll<HTMLButtonElement>('.ask-branches button').forEach((button) => {
          expect(button.disabled).toBe(true);
          button.click();
        });
        testId('ask-stop')!.click();
      });
      expect(onBranch).not.toHaveBeenCalled();
      expect(actions.onStop).toHaveBeenCalledTimes(1);
      const terminal = mount(message({ status: 'error', error: 'Fixture failure' }), false, undefined, {
        variant,
        regenerating: true,
      });
      const retry = testId('ask-regenerate') as HTMLButtonElement;
      expect(retry.textContent).toBe(ANSWER_COPY.retry);
      expect(retry.disabled).toBe(true);
      act(() => retry.click());
      expect(terminal.onRegenerate).not.toHaveBeenCalled();
      expect(testId('ask-stop')).toBeNull();
    }
  });
}

describe('the answer frame (refine-contact-ask-presentation)', () => {
  it('a pane answer has no Brief label', () => {
    mount(message({ content: 'You agreed to hold the panel on Thursday.' }), false, undefined, { variant: 'pane' });
    expect(container.querySelector('.brief-mark')).toBeNull();
    expect(container.querySelector('.ask-answer__text')?.textContent).toContain('hold the panel');
    expect(testId('ask-copy')).not.toBeNull();
    expect(testId('ask-regenerate')).not.toBeNull();
  });

  it('a page answer has no visible Brief label', () => {
    mount(message({ content: 'ok' }));
    expect(container.querySelector('.brief-mark')).toBeNull();
    expect(container.querySelector('article.ask-answer')?.getAttribute('aria-label')).toBe('Brief answer');
  });
});

describe('Tool activity disclosure (refine-contact-ask-presentation)', () => {
  const call = (overrides: Partial<ChatToolCall> = {}): ChatToolCall => ({
    id: 't1',
    messageId: 'a-1',
    seq: 0,
    name: 'search',
    arguments: { query: 'Lisbon' },
    status: 'ok',
    error: null,
    resultText: '{"records":[{"id":"gmail:18f3a9"}]}',
    recordIds: ['gmail:18f3a9'],
    startedAt: NOW,
    finishedAt: NOW,
    ...overrides,
  });
  const read = (recordId: string): ContextItem => ({
    id: `i-${recordId}`,
    chatId: 'chat-1',
    messageId: 'a-1',
    contentId: `content:${recordId}`,
    reference: { kind: 'source', source: 'gmail', accountId: 'acct', recordId },
    entry: {
      contentId: `content:${recordId}`,
      source: 'gmail',
      context: 'work',
      timestamp: NOW,
      title: null,
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: '',
    },
    origin: 'retrieval',
    attachedAt: NOW,
    sourceRemoved: false,
    toolCallId: 't1',
    sentAs: 'whole',
  });
  const props = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    toolCalls: [call()],
    recordTitle: () => 'Q3 launch sync',
    recordHref: () => '/ask/chat-1/sources/i1',
    ...extra,
  });
  const toggle = (): HTMLButtonElement => testId('ask-tools')!.querySelector('button')!;
  const region = (): HTMLElement => document.getElementById(toggle().getAttribute('aria-controls')!)!;
  const before = (a: Element | null, b: Element | null): boolean =>
    a !== null && b !== null && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  it('places Tool activity after the read line and text without a Sources list', () => {
    mount(
      message({ content: 'Thursday works {{cite:content:gmail:18f3a9}}.' }),
      false,
      undefined,
      props({ readItems: [read('g1')] }),
    );
    const text = container.querySelector('.ask-answer__text');
    expect(testId('ask-answer-read')?.textContent).toBe('Read 1 Gmail message');
    expect(before(text, testId('ask-answer-read'))).toBe(true);
    expect(before(testId('ask-answer-read'), testId('ask-tools'))).toBe(true);
    expect(testId('ask-answer-sources')).toBeNull();
  });

  it("shows a completed answer's tool activity collapsed", () => {
    mount(message({ content: 'ok' }), false, undefined, props());
    expect(toggle().querySelector('.ask-answer__tools-label')?.textContent).toBe('Tool activity');
    expect(toggle().querySelector('.brief-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(toggle().getAttribute('type')).toBe('button');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-controls')).toBe(region().id);
    // Not a landmark: a chat of many answers must not list many regions all named Tool activity.
    expect(region().getAttribute('role')).toBeNull();
    expect(region().hidden).toBe(true);
  });

  it('expands and collapses inline from the keyboard', () => {
    mount(message({ content: 'ok' }), false, undefined, props());
    act(() => toggle().focus());
    expect(document.activeElement).toBe(toggle());
    // A native button turns Enter and Space into a click.
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(region().hidden).toBe(false);
    expect(region().querySelector('[data-testid="ask-tool-0"]')).not.toBeNull();
    expect(region().querySelector('a')?.getAttribute('href')).toBe('/ask/chat-1/sources/i1');
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(region().hidden).toBe(true);
  });

  it("keeps the user's choice while the answer streams and finishes", () => {
    mount(message({ content: 'Thurs', status: 'streaming' }), false, undefined, props());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    mount(message({ content: 'Thursday works', status: 'streaming' }), false, undefined, props());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    mount(message({ content: 'Thursday works.', status: 'complete' }), false, undefined, props());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('a completed answer opened by the user stays open through a rerender', () => {
    mount(message({ content: 'ok' }), false, undefined, props());
    act(() => toggle().click());
    mount(message({ content: 'ok' }), false, undefined, props({ readItems: [read('g1')] }));
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('collapses at the finish when the user never chose', () => {
    mount(message({ content: 'Thurs', status: 'streaming' }), false, undefined, props());
    expect(region().hidden).toBe(false);
    mount(message({ content: 'Thursday.', status: 'complete' }), false, undefined, props());
    expect(region().hidden).toBe(true);
  });

  it('shows no Tool activity without tool calls', () => {
    mount(message({ content: 'ok' }), false, undefined, props({ toolCalls: [] }));
    expect(testId('ask-tools')).toBeNull();
  });

  it('puts Tool activity right after the text when nothing was read, and keeps a failed call inspectable', () => {
    mount(
      message({ content: 'I could not read it.', status: 'error', error: 'The model stopped.' }),
      false,
      undefined,
      props({ toolCalls: [call({ status: 'error', error: 'Unknown thread rt:9', resultText: null, recordIds: [] })] }),
    );
    expect(testId('ask-answer-read')).toBeNull();
    expect(before(container.querySelector('.ask-answer__text'), testId('ask-tools'))).toBe(true);
    act(() => toggle().click());
    expect(region().textContent).toContain('Unknown thread rt:9');
    expect(region().contains(testId('ask-answer-error'))).toBe(false);
    expect(testId('ask-answer-error')?.textContent).toBe('The model stopped.');
  });

  // The Ask page and the Contact pane remount every answer when the chat's head moves (a follow-up, a regenerate or a
  // branch switch); the user's choice lives above that remount.
  it('keeps the choice when the answer remounts under the same choices provider', () => {
    const answer = (key: string) =>
      h(
        ToolActivityChoicesProvider,
        null,
        h(
          React.Fragment,
          { key },
          h(AnswerMessage, {
            message: message({ content: 'ok' }),
            titleById: titles,
            noSources: false,
            onStop: vi.fn(),
            onRegenerate: vi.fn(),
            onCopy: vi.fn(),
            ...props(),
          }),
        ),
      );
    act(() => root.render(h(MemoryRouter, null, answer('head-1'))));
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    act(() => root.render(h(MemoryRouter, null, answer('head-2'))));
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('stays open at the finish when focus is inside the tool activity', () => {
    mount(message({ content: 'Thurs', status: 'streaming' }), false, undefined, props());
    const link = region().querySelector('a') ?? region().querySelector('summary');
    act(() => {
      (link as HTMLElement).focus();
    });
    mount(message({ content: 'Thursday.', status: 'complete' }), false, undefined, props());
    expect(region().hidden).toBe(false);
  });

  it('puts pane Tool activity before the answer and starts it collapsed during streaming', () => {
    mount(message({ content: 'Working', status: 'streaming' }), false, undefined, {
      ...props({ toolCalls: [call({ status: 'running', finishedAt: null })] }),
      variant: 'pane',
    });
    expect(before(testId('ask-tools'), container.querySelector('.ask-answer__text'))).toBe(true);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('Running');
    expect(testId('ask-stop')).not.toBeNull();
  });

  it('reports pane activity as failed until all calls succeed', () => {
    const first = call({ status: 'running', finishedAt: null });
    const second = call({ id: 't2', seq: 1, status: 'error', error: 'Search failed' });
    mount(message({ content: 'Working', status: 'streaming' }), false, undefined, {
      ...props({ toolCalls: [first, second] }),
      variant: 'pane',
    });
    expect(toggle().textContent).toContain('Failed');
    expect(toggle().textContent).not.toContain('Complete');
    mount(message({ content: 'Done' }), false, undefined, {
      ...props({ toolCalls: [call(), call({ id: 't2', seq: 1 })] }),
      variant: 'pane',
    });
    expect(toggle().textContent).toContain('Complete');
    expect(before(container.querySelector('.ask-answer__text'), testId('ask-tools'))).toBe(true);
  });

  it('keeps focus on pane Tool activity when the finished answer moves it after the text', () => {
    mount(message({ content: 'Working', status: 'streaming' }), false, undefined, {
      ...props({ toolCalls: [call({ status: 'running', finishedAt: null })] }),
      variant: 'pane',
    });
    act(() => toggle().focus());
    act(() => toggle().click());
    expect(document.activeElement).toBe(toggle());
    mount(message({ content: 'Done' }), false, undefined, { ...props(), variant: 'pane' });
    expect(before(container.querySelector('.ask-answer__text'), testId('ask-tools'))).toBe(true);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(toggle());
  });

  it('leaves focus alone when pane Tool activity moves without it', () => {
    mount(message({ content: 'Working', status: 'streaming' }), false, undefined, {
      ...props({ toolCalls: [call({ status: 'running', finishedAt: null })] }),
      variant: 'pane',
    });
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    act(() => outside.focus());
    mount(message({ content: 'Done' }), false, undefined, { ...props(), variant: 'pane' });
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('counts only distinct linked citations in pane Sources and leaves notices outside', () => {
    mount(
      message({
        content: 'See {{cite:content:gmail:18f3a9}}, {{cite:content:gmail:18f3a9}}, and {{cite:content:missing}}.',
        notice: 'tool-limit',
      }),
      true,
      new Map([['content:gmail:18f3a9', '/ask/chat-1/sources/i1']]),
      {
        ...props({ readItems: [read('g1')] }),
        variant: 'pane',
      },
    );
    const sources = testId('ask-answer-sources')!;
    const sourceToggle = container.querySelector<HTMLButtonElement>('[data-testid="ask-sources-toggle"]')!;
    expect(before(testId('ask-answer-read'), sourceToggle)).toBe(true);
    expect(sourceToggle.textContent).toContain('Sources');
    expect(sourceToggle.textContent).toContain('1');
    expect(sourceToggle.getAttribute('aria-expanded')).toBe('false');
    expect(sources.hidden).toBe(true);
    expect(testId('ask-answer-no-sources')?.hidden).not.toBe(true);
    expect(testId('ask-answer-tool-limit')?.hidden).not.toBe(true);
    act(() => sourceToggle.click());
    expect(sources.hidden).toBe(false);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(sources.querySelectorAll('a')).toHaveLength(1);
  });

  it('keeps pane Sources choice across a remounted answer', () => {
    const answer = (key: string) =>
      h(
        ToolActivityChoicesProvider,
        null,
        h(
          React.Fragment,
          { key },
          h(AnswerMessage, {
            message: message({ content: 'See {{cite:content:gmail:18f3a9}}.' }),
            titleById: titles,
            hrefById: new Map([['content:gmail:18f3a9', '/ask/chat-1/sources/i1']]),
            noSources: false,
            onStop: vi.fn(),
            onRegenerate: vi.fn(),
            onCopy: vi.fn(),
            variant: 'pane',
            ...props(),
          }),
        ),
      );
    act(() => root.render(h(MemoryRouter, null, answer('head-1'))));
    const sourceToggle = () => container.querySelector<HTMLButtonElement>('[data-testid="ask-sources-toggle"]')!;
    act(() => sourceToggle().click());
    act(() => root.render(h(MemoryRouter, null, answer('head-2'))));
    expect(sourceToggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps a focused pane source link visible while the answer finishes', () => {
    const cited = 'See {{cite:content:gmail:18f3a9}}.';
    const hrefs = new Map([['content:gmail:18f3a9', '/ask/chat-1/sources/i1']]);
    mount(message({ content: cited, status: 'streaming' }), false, hrefs, { variant: 'pane' });
    const sourceToggle = container.querySelector<HTMLButtonElement>('[data-testid="ask-sources-toggle"]')!;
    act(() => sourceToggle.click());
    const link = testId('ask-answer-sources')!.querySelector('a')!;
    act(() => link.focus());
    mount(message({ content: cited, status: 'complete' }), false, hrefs, { variant: 'pane' });
    expect(document.activeElement).toBe(link);
    expect(testId('ask-answer-sources')?.hidden).toBe(false);
  });
});
