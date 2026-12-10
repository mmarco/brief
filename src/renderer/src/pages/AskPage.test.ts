/**
 * The Ask page's two pure rules (D63, D64, §4.3 Copy).
 *
 * The offset rule is the one that matters: main flushes the row every 500 ms
 * but streams every 50 ms, so a reopened chat must be able to tell "this is
 * next" from "I already have this" from "I missed something".
 */

import { describe, expect, it } from 'vitest';
import { applyDelta, citationMapsByAnswer, composerCaption, copyText, upsertToolCall } from './AskPage.js';
import type { ChatMessage, ChatToolCall, ContextItem } from '../../../shared/web/types.js';
import { DEFAULT_LLM_SETTINGS } from '../../../shared/web/types.js';
import { ASK_KEY_MISSING_TEXT } from '../../../shared/web/askBackends.js';
import { LOCAL_ASK_BLOCKED_TEXT, type LocalAskModelStatus } from '../../../shared/web/localAskModels.js';

const NOW = Date.UTC(2026, 8, 15, 12, 0);

function message(content: string): ChatMessage {
  return {
    id: 'a-1',
    chatId: 'chat-1',
    parentId: 'u-1',
    siblingIndex: 0,
    siblingCount: 1,
    role: 'assistant',
    content,
    status: 'complete',
    finish: 'stop',
    error: null,
    provider: 'anthropic',
    modelId: 'claude-sonnet-5',
    tier: 1,
    downgradeReason: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    citationsRemoved: false,
    notice: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe('applyDelta', () => {
  it('appends the delta that starts where the text ends', () => {
    expect(applyDelta('Anna ', { offset: 5, text: 'moved it.' })).toEqual({
      text: 'Anna moved it.',
      gap: false,
    });
  });

  it('ignores a delta it already has, so a replay never doubles the text', () => {
    expect(applyDelta('Anna moved it.', { offset: 5, text: 'moved it.' })).toEqual({
      text: 'Anna moved it.',
      gap: false,
    });
  });

  it('reports a gap rather than guessing at the missing middle', () => {
    expect(applyDelta('Anna ', { offset: 40, text: 'to Thursday.' })).toEqual({
      text: 'Anna ',
      gap: true,
    });
  });

  it('starts an empty message from offset zero', () => {
    expect(applyDelta('', { offset: 0, text: 'The' })).toEqual({ text: 'The', gap: false });
  });
});

describe('copyText', () => {
  const titles = new Map([
    ['content:gmail:18f3a9', 'Q3 launch sync'],
    ['content:imessage:7', 'Thursday?'],
  ]);

  it('renders citations as their source titles', () => {
    expect(
      copyText(message('Anna moved it {{cite:content:gmail:18f3a9}} after {{cite:content:imessage:7}}.'), titles),
    ).toBe('Anna moved it Q3 launch sync after Thursday?.');
  });

  it('leaves a citation it has no title for exactly as written', () => {
    expect(copyText(message('See {{cite:content:gmail:unknown}}.'), titles)).toBe(
      'See {{cite:content:gmail:unknown}}.',
    );
  });

  it('returns plain text untouched', () => {
    expect(copyText(message('No citations here.'), titles)).toBe('No citations here.');
  });
});

it('keeps citation links on the sources available to each answer', () => {
  const messages: ChatMessage[] = [
    { ...message('first'), id: 'u-1', role: 'user', parentId: null },
    { ...message('answer one'), id: 'a-1', parentId: 'u-1' },
    { ...message('second'), id: 'u-2', role: 'user', parentId: 'a-1' },
    { ...message('answer two'), id: 'a-2', parentId: 'u-2' },
  ];
  const items = [
    {
      id: 'old-copy',
      chatId: 'chat-1',
      messageId: 'u-1',
      contentId: 'record-1',
      entry: { title: 'Original', source: 'gmail' },
    },
    {
      id: 'new-copy',
      chatId: 'chat-1',
      messageId: 'u-2',
      contentId: 'record-1',
      entry: { title: 'Changed', source: 'gmail' },
    },
    {
      id: 'later-source',
      chatId: 'chat-1',
      messageId: 'u-2',
      contentId: 'record-2',
      entry: { title: 'Later', source: 'gmail' },
    },
  ] as ContextItem[];
  const maps = citationMapsByAnswer(messages, items);
  expect(maps.get('a-1')?.hrefs.get('content:record-1')).toBe('/ask/chat-1?thread=old-copy');
  expect(maps.get('a-1')?.hrefs.has('content:record-2')).toBe(false);
  expect(maps.get('a-2')?.hrefs.get('content:record-1')).toBe('/ask/chat-1?thread=old-copy');
  expect(maps.get('a-2')?.hrefs.get('content:record-2')).toBe('/ask/chat-1?thread=later-source');
  expect(maps.get('a-1')?.copies.has('content:record-2')).toBe(false);
  for (const map of maps.values()) {
    for (const [id, item] of map.copies) {
      expect(map.hrefs.get(id)).toBe(`/ask/${item.chatId}?thread=${item.id}`);
    }
    expect(map.copies.get('content:record-1')).toBe(items[0]);
  }
  // An abandoned branch's copies cannot leak into the selected branch.
  const other = citationMapsByAnswer([messages[0]!, messages[1]!], items.slice(1));
  expect(other.get('a-1')?.copies.size).toBe(0);
});

it.each(['slack', 'imessage', 'whatsapp'] as const)(
  'opens the first authorized %s message copy through the Inbox gateway',
  (source) => {
    const messages: ChatMessage[] = [
      { ...message('question'), id: 'u-1', role: 'user', parentId: null },
      { ...message('first answer'), id: 'a-1', parentId: 'u-1' },
      { ...message('follow-up'), id: 'u-2', role: 'user', parentId: 'a-1' },
      { ...message('second answer'), id: 'a-2', parentId: 'u-2' },
    ];
    const first = {
      id: 'one',
      chatId: 'chat',
      messageId: 'u-1',
      contentId: 'one',
      entry: { source, title: 'Original' },
    } as ContextItem;
    const later = {
      ...first,
      id: 'later',
      messageId: 'u-2',
      entry: { source, title: 'Changed' },
    } as ContextItem;
    const future = {
      ...first,
      id: 'future',
      messageId: 'u-2',
      contentId: 'future',
    } as ContextItem;
    const maps = citationMapsByAnswer(messages, [first, later, future]);
    expect(maps.get('a-1')?.hrefs.get('content:one')).toBe('/ask/chat?thread=one');
    expect(maps.get('a-2')?.hrefs.get('content:one')).toBe('/ask/chat?thread=one');
    expect(maps.get('a-2')?.copies.get('content:one')).toBe(first);
    expect(maps.get('a-1')?.hrefs.has('content:future')).toBe(false);
  },
);

it('opens non-message citations in the shared current-content reader', () => {
  const answer = message('answer');
  const item = {
    id: 'mail',
    chatId: 'chat',
    messageId: answer.id,
    contentId: 'mail',
    entry: { source: 'apple-notes', title: 'Subject' },
  } as ContextItem;
  expect(citationMapsByAnswer([answer], [item]).get(answer.id)?.hrefs.get('content:mail')).toBe(
    '/ask/chat?thread=mail',
  );
});

it('lets an answer cite the copies its own tools made, and later answers cite them too', () => {
  const messages: ChatMessage[] = [
    { ...message('q'), id: 'u-1', role: 'user', parentId: null },
    { ...message('a'), id: 'a-1', parentId: 'u-1' },
    { ...message('q2'), id: 'u-2', role: 'user', parentId: 'a-1' },
    { ...message('a2'), id: 'a-2', parentId: 'u-2' },
  ];
  const items = [
    {
      id: 'tool-copy',
      chatId: 'chat-1',
      messageId: 'a-1',
      contentId: 'gmail:1',
      entry: { title: 'Offsite', source: 'gmail' },
    },
  ] as ContextItem[];
  const maps = citationMapsByAnswer(messages, items);
  expect(maps.get('a-1')?.titles.get('content:gmail:1')).toBe('Offsite');
  expect(maps.get('a-2')?.hrefs.get('content:gmail:1')).toBe('/ask/chat-1?thread=tool-copy');
  expect(maps.get('a-2')?.copies.get('content:gmail:1')).toBe(items[0]);
});

it('upserts a tool call by id, keeping start order', () => {
  const call = (id: string, status: ChatToolCall['status']): ChatToolCall => ({
    id,
    messageId: 'a',
    seq: 0,
    name: 'search',
    arguments: {},
    status,
    error: null,
    resultText: null,
    recordIds: [],
    startedAt: 0,
    finishedAt: null,
  });
  const one = upsertToolCall([], call('t1', 'running'));
  const two = upsertToolCall(one, call('t2', 'running'));
  expect(upsertToolCall(two, call('t1', 'ok')).map((c) => [c.id, c.status])).toEqual([
    ['t1', 'ok'],
    ['t2', 'running'],
  ]);
});

// Value: protects=the question box names the model that will answer and explains where its records go, or blocks with the missing key's guidance (REV-24, refine-contact-ask-presentation D4); fails_when=a backend shows the wrong provider, the default Claude model reads as a fixed "Claude", a saved model is dropped, a local backend claims a cloud destination, or a missing key still offers Send; why_new=AskPage.render.test covers only LLM API; seam=none
describe('composerCaption', () => {
  const settings = (backend: 'anthropic' | 'llmapi' | 'openai' | 'llamacpp', model: string | null = null) => ({
    ...DEFAULT_LLM_SETTINGS,
    ask: {
      backend,
      models: {
        anthropic: backend === 'anthropic' ? model : null,
        llmapi: backend === 'llmapi' ? model : null,
        openrouter: null,
        openai: backend === 'openai' ? model : null,
        llamacpp: backend === 'llamacpp' ? model : null,
      },
      efforts: { llmapi: null },
      systemPrompt: '',
    },
    priorityMatching: true,
    decisionModels: { llmapi: null, openrouter: null, openai: null },
  });
  const both = { anthropic: true, llmapi: true, openrouter: false, openai: false };
  const none = { anthropic: false, llmapi: false, openrouter: false, openai: false };
  it('Claude with its key names the default model, and the tooltip names Anthropic and Settings', () => {
    expect(composerCaption(settings('anthropic'), both)).toEqual({
      blocked: false,
      model: 'claude-sonnet-5',
      detail: 'Records Claude reads are sent to Anthropic. Change the model in Settings.',
    });
    expect(composerCaption(settings('anthropic', 'claude-opus-5'), both)).toMatchObject({ model: 'claude-opus-5' });
  });
  it('LLM API names its model and says records go to llmapi.ai and the model provider', () => {
    const caption = composerCaption(settings('llmapi'), both);
    expect(caption).toMatchObject({ blocked: false, model: 'gpt-6-sol' });
    expect(caption && !caption.blocked && caption.detail).toBe(
      "Records the model reads are sent to llmapi.ai and the model's provider. Change the model in Settings.",
    );
    expect(composerCaption(settings('llmapi', 'anthropic/claude-sonnet-5-extended-thinking'), both)).toMatchObject({
      model: 'anthropic/claude-sonnet-5-extended-thinking',
    });
  });
  // Value: protects=ask-backends "OpenAI provider" (unify-ai-provider 7.3): the box names OpenAI's model and that
  // records go to OpenAI, and blocks without the key; fails_when=it names another destination or sends without a key
  it('OpenAI names its default model, says records go to OpenAI, and is blocked without its key', () => {
    const caption = composerCaption(settings('openai'), { ...none, openai: true });
    expect(caption).toMatchObject({ blocked: false, model: 'gpt-6-sol' });
    expect(caption && !caption.blocked && caption.detail).toBe(
      'Records the model reads are sent to OpenAI. Change the model in Settings.',
    );
    expect(composerCaption(settings('openai'), both)).toEqual({ text: ASK_KEY_MISSING_TEXT.openai, blocked: true });
  });
  it('Claude without its key is blocked with the exact copy', () => {
    expect(composerCaption(settings('anthropic'), { ...none, llmapi: true })).toEqual({
      text: ASK_KEY_MISSING_TEXT.anthropic,
      blocked: true,
    });
  });
  it('LLM API without its key is blocked', () => {
    expect(composerCaption(settings('llmapi'), { ...none, anthropic: true })).toEqual({
      text: ASK_KEY_MISSING_TEXT.llmapi,
      blocked: true,
    });
  });
  it('Bonsai is never blocked for a key, and its tooltip never names a cloud destination', () => {
    const caption = composerCaption(settings('llamacpp'), none);
    expect(caption).toMatchObject({ blocked: false, model: 'Ternary-Bonsai-2-27B' });
    const detail = caption && !caption.blocked ? caption.detail : '';
    expect(detail).toContain('stay on this Mac');
    expect(detail).toContain('Change the model in Settings.');
    expect(detail).not.toMatch(/Anthropic|llmapi|sent to/);
  });
  // Value: protects=ask-backends readiness "Bonsai not downloaded" and "Server crashes" (self-contained-mac-install
  // 5.3): Brief's own model that cannot answer blocks Send with guidance; a user-run server, or an unknown state, never
  // does; fails_when=a not-downloaded or stopped model still offers Send, or Windows' unmanaged server gets blocked;
  // seam=composerCaption's local status argument
  it("Bonsai is blocked while Brief's own model cannot answer, and only then", () => {
    const local = (state: LocalAskModelStatus['state'], managed = true): LocalAskModelStatus => ({
      state,
      managed,
      progress: null,
      foundPath: null,
      error: null,
    });
    for (const state of ['not-downloaded', 'downloading', 'verifying', 'verify-failed', 'not-running'] as const) {
      expect(composerCaption(settings('llamacpp'), both, local(state)), state).toEqual({
        text: LOCAL_ASK_BLOCKED_TEXT[state],
        blocked: true,
      });
    }
    for (const state of ['ready', 'loading', 'starting'] as const)
      expect(composerCaption(settings('llamacpp'), both, local(state))?.blocked, state).toBe(false);
    expect(composerCaption(settings('llamacpp'), both, local('external', false))).toMatchObject({
      detail: expect.stringContaining('stay on this Mac'),
    });
    expect(composerCaption(settings('llamacpp'), both, local('not-running', false))?.blocked).toBe(false);
    expect(composerCaption(settings('anthropic'), both, local('not-downloaded'))?.blocked).toBe(false);
  });
  it('unknown readiness is not blocked: main stays the authority; unknown settings show nothing', () => {
    expect(composerCaption(settings('anthropic'), null)?.blocked).toBe(false);
    expect(composerCaption(null, none)).toBeNull();
  });
});

// Value: protects=a chat citation reads as its sender and place ("Karen Larson · Slack › DM"), never the source id ("slack"); fails_when=the pill falls back to entry.source for a message without a title; why_new=live-run finding on add-slack-source; seam=copyTitle
it('names a chat citation by its sender and place, never by its source id', () => {
  const messages: ChatMessage[] = [
    { ...message('q'), id: 'u-1', role: 'user', parentId: null },
    { ...message('a'), id: 'a-1', parentId: 'u-1' },
  ];
  const items = [
    {
      id: 'c1',
      chatId: 'chat-1',
      messageId: 'a-1',
      contentId: 'slack:1',
      entry: {
        title: null,
        source: 'slack',
        place: { sender: { self: false, name: 'Karen Larson' }, where: { kind: 'dm', with: null }, people: null },
      },
    },
    {
      id: 'c2',
      chatId: 'chat-1',
      messageId: 'a-1',
      contentId: 'whatsapp:1',
      entry: {
        title: null,
        source: 'whatsapp',
        place: {
          sender: { self: true, name: '' },
          where: { kind: 'group', name: 'Família', firstNames: [], members: 4 },
          people: null,
        },
      },
    },
    { id: 'c3', chatId: 'chat-1', messageId: 'a-1', contentId: 'slack:2', entry: { title: null, source: 'slack' } },
  ] as unknown as ContextItem[];
  const titles = citationMapsByAnswer(messages, items).get('a-1')?.titles;
  expect(titles?.get('content:slack:1')).toBe('Karen Larson · Slack › DM');
  expect(titles?.get('content:whatsapp:1')).toBe('You · WhatsApp › Família');
  expect(titles?.get('content:slack:2')).toBe('Slack');
});
