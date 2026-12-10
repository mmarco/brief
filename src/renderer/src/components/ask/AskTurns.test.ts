// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ChatMessage, ChatView } from '../../../../shared/web/types.js';
import type { useAskSession } from '../../lib/useAskSession.js';
import { AskTurns } from './AskTurns.js';

const h = React.createElement;
const now = Date.UTC(2026, 8, 15, 12);
let host: HTMLDivElement;
let root: Root;

function message(role: ChatMessage['role'], content: string, parentId: string | null): ChatMessage {
  return {
    id: role === 'user' ? 'q-1' : 'a-1',
    chatId: 'chat-1',
    parentId,
    siblingIndex: 0,
    siblingCount: 1,
    role,
    content,
    status: 'complete',
    finish: 'stop',
    error: null,
    provider: null,
    modelId: null,
    tier: null,
    downgradeReason: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    citationsRemoved: false,
    notice: null,
    createdAt: now,
    updatedAt: now,
  };
}

function render(view: ChatView, variant: 'page' | 'dock' | 'pane' = 'page'): void {
  const session = {
    chat: view,
    regenerating: false,
    stop: () => undefined,
    regenerate: () => undefined,
    switchBranch: () => undefined,
  } as unknown as ReturnType<typeof useAskSession>;
  act(() => root.render(h(MemoryRouter, null, h(AskTurns, { session, citationMaps: new Map(), variant }))));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it.each(['page', 'dock', 'pane'] as const)('uses the saved selected Contact for %s turns', (variant) => {
  const question = {
    ...message('user', 'Ask @Ana Lopez?', null),
    contactMention: { contactId: 'c-ana', start: 4, end: 14 },
  };
  const answer = message('assistant', '@Ana Lopez replied; @Other Person did not.', question.id);
  const view: ChatView = {
    chat: {
      id: 'chat-1',
      title: 'Ask',
      titleIsCustom: false,
      lastActiveAt: now,
      messageCount: 2,
      hasRemovedSources: false,
      streaming: false,
      draft: '',
      viewAnchorMessageId: null,
      headMessageId: answer.id,
      contactId: 'c-other',
      contactName: 'Other Person',
    },
    messages: [question, answer],
    items: [],
    toolCalls: [],
  };
  render(view, variant);
  expect(host.querySelectorAll('[data-contact-profile-trigger="c-ana"]')).toHaveLength(2);
  expect(host.querySelector('[data-contact-profile-trigger="c-other"]')).toBeNull();
  expect(host.textContent).toContain('@Other Person did not.');
});

it('uses the persisted chat link when no question mention exists', () => {
  const question = message('user', 'What happened?', null);
  const answer = message('assistant', '@Ana Lopez replied.', question.id);
  render({
    chat: {
      id: 'chat-1',
      title: 'Ask',
      titleIsCustom: false,
      lastActiveAt: now,
      messageCount: 2,
      hasRemovedSources: false,
      streaming: false,
      draft: '',
      viewAnchorMessageId: null,
      headMessageId: answer.id,
      contactId: 'c-ana',
      contactName: 'Ana Lopez',
    },
    messages: [question, answer],
    items: [],
    toolCalls: [],
  });
  expect(host.querySelectorAll('[data-contact-profile-trigger="c-ana"]')).toHaveLength(1);
});

it('keeps a stale question mention inert', () => {
  const question = {
    ...message('user', 'Ask Ana Lopez?', null),
    contactMention: { contactId: 'c-ana', start: 4, end: 14 },
  };
  const answer = message('assistant', '@Ana Lopez replied.', question.id);
  render({
    chat: {
      id: 'chat-1',
      title: 'Ask',
      titleIsCustom: false,
      lastActiveAt: now,
      messageCount: 2,
      hasRemovedSources: false,
      streaming: false,
      draft: '',
      viewAnchorMessageId: null,
      headMessageId: answer.id,
    },
    messages: [question, answer],
    items: [],
    toolCalls: [],
  });
  expect(host.querySelector('[data-contact-profile-trigger]')).toBeNull();
});
