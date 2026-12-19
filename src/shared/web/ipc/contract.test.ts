/**
 * The IPC declaration's completeness (ipc-boundary spec). Handlers are checked
 * twice elsewhere: the composition root must build the full `Handlers` type
 * (tsc), and registerAll refuses a missing or undeclared handler at boot
 * (src/main/ipc/registry.test.ts). This file checks the declaration itself and
 * everything that can only be checked in the sources.
 */
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { EVENTS, REQUESTS, type RequestName, type RequestResult } from './contract';
import { REQUEST_CHANNELS } from './channels';
import { CONTACT_INTERACTION_SOURCES } from '../types';
import { SOURCE_DESCRIPTORS } from '../sourceDescriptors';

vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: () => undefined }, ipcRenderer: {} }));

const ROOT = join(__dirname, '..', '..', '..', '..');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
/** Every non-test source outside the renderer and preload, with comments removed. */
const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const backendSources = ['main', 'db', 'index', 'ask', 'mcp', 'llm', 'connectors', 'source', 'shared']
  .flatMap((dir) => sources(join(ROOT, 'src', dir)))
  .map((path) => ({
    path: relative(ROOT, path).replaceAll('\\', '/'),
    text: stripComments(readFileSync(path, 'utf8')),
  }));
const rendererText = sources(join(ROOT, 'src', 'renderer', 'src'))
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');
/** Neutral compose requests for all supported mail providers. */
const COMPOSE_REQUESTS = [
  'composeOpen',
  'composeSave',
  'composeFlush',
  'composeSend',
  'composeCheckSent',
  'composeResolveConflict',
  'composeCloneFrom',
  'composeAbandon',
  'composeDiscard',
  'composeClose',
  'composePickAttachments',
  'composeRemoveAttachment',
  'composeAccounts',
  'composeQuitAnswer',
] as const;

describe('the IPC declaration', () => {
  it('send list reads accept a conversation filter and refuse an empty one', () => {
    expect(REQUESTS.whatsappBatches.args.safeParse([{ accountId: 'A', targetJid: 'x@s.whatsapp.net' }]).success).toBe(
      true,
    );
    expect(REQUESTS.whatsappBatches.args.safeParse([{ accountId: 'A', targetJid: '' }]).success).toBe(false);
    expect(REQUESTS.slackSendAttempts.args.safeParse([{ accountId: 'A', conversationId: 'C1' }]).success).toBe(true);
    expect(REQUESTS.slackSendAttempts.args.safeParse([{ accountId: 'A', conversationId: '' }]).success).toBe(false);
  });

  it('accepts only known or unknown Contact status page filters', () => {
    const args = REQUESTS.listContactsPage.args;
    expect(args.safeParse([{ limit: 50 }]).success).toBe(true);
    expect(args.safeParse([{ limit: 50, status: 'known' }]).success).toBe(true);
    expect(args.safeParse([{ limit: 50, status: 'unknown' }]).success).toBe(true);
    expect(args.safeParse([{ limit: 50, status: 'pending' }]).success).toBe(false);
  });

  it('bounds scoped attention conversation pages, member reads and exact-target writes', () => {
    const ref = { source: 'slack', accountId: 'A', identity: { kind: 'native', id: 'C' } };
    expect(
      REQUESTS.listAttentionConversations.args.safeParse([{ source: 'slack', accountId: 'A', limit: 50 }]).success,
    ).toBe(true);
    expect(
      REQUESTS.listAttentionConversations.args.safeParse([{ source: 'slack', accountId: 'A', limit: 51 }]).success,
    ).toBe(false);
    expect(REQUESTS.listAttentionConversations.args.safeParse([{ source: 'slack', limit: 1 }]).success).toBe(false);
    expect(REQUESTS.listAttentionConversationMembers.args.safeParse([{ conversation: ref, limit: 51 }]).success).toBe(
      false,
    );
    expect(REQUESTS.setConversationAttention.args.safeParse([{ conversation: ref, level: null }]).success).toBe(true);
    expect(REQUESTS.setConversationAttention.args.safeParse([{ conversation: ref, level: 'urgent' }]).success).toBe(
      false,
    );
  });
  it('takes a Done mark as an integer order value or null, and nothing else', () => {
    const ref = { source: 'gmail', accountId: 'A', identity: { kind: 'native', id: 'thread' } };
    expect(REQUESTS.setConversationDone.channel).toBe('brief:setConversationDone');
    expect(REQUESTS.setConversationDone.execution).toBe('effect');
    for (const through of [1_700_000_000_000, -1, null])
      expect(REQUESTS.setConversationDone.args.safeParse([{ conversation: ref, through }]).success).toBe(true);
    for (const through of [1.5, Number.NaN, '10', undefined])
      expect(REQUESTS.setConversationDone.args.safeParse([{ conversation: ref, through }]).success).toBe(false);
    // An unknown key is refused.
    expect(
      REQUESTS.setConversationDone.args.safeParse([{ conversation: ref, through: 1, accountId: 'A' }]).success,
    ).toBe(false);
  });
  // Value: protects=the Undo of a Done names only the conversation; main takes back its own last mark (add-inbox-priorities
  // D8); fails_when=Undo can send a value to write, or an extra key; why_new=task 4.5; seam=none
  it('takes back a Done by the conversation only', () => {
    const ref = { source: 'gmail', accountId: 'A', identity: { kind: 'native', id: 'thread' } };
    expect(REQUESTS.undoConversationDone.channel).toBe('brief:undoConversationDone');
    expect(REQUESTS.undoConversationDone.execution).toBe('effect');
    expect(REQUESTS.undoConversationDone.args.safeParse([ref]).success).toBe(true);
    for (const bad of [[{ conversation: ref, through: 1 }], [ref, 1], [{ ...ref, source: 'obsidian' }], []])
      expect(REQUESTS.undoConversationDone.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  // Value: protects=the Priorities page's requests and the matcher's status event (add-inbox-priorities task 4.5): reads
  // are reads, writes are effects, and each write takes a bounded shape; fails_when=a write is declared a read (it would
  // run on the background lane), a quadrant outside 1 to 4 or an extra key passes, or the status event is missing;
  // why_new=task 4.5; seam=none
  it('declares the priority requests, their shapes and the matching status event', () => {
    expect(REQUESTS.listPriorities.execution).toBe('reader');
    expect(REQUESTS.getPriorityMatchingStatus.execution).toBe('main-state-read');
    for (const name of [
      'addPriority',
      'editPriorityText',
      'removePriority',
      'movePriority',
      'setPriorityToday',
      'clearPriorityTodayMarks',
      'answerPriorityDayPrompt',
    ] as const) {
      expect(REQUESTS[name].execution, name).toBe('effect');
      expect(REQUESTS[name].channel, name).toBe(`brief:${name}`);
    }
    const add = REQUESTS.addPriority.args;
    for (const quadrant of [1, 2, 3, 4]) expect(add.safeParse([{ quadrant, text: 'A' }]).success).toBe(true);
    for (const quadrant of [0, 5, 1.5, '1']) expect(add.safeParse([{ quadrant, text: 'A' }]).success).toBe(false);
    // The owner refuses a text outside 1 to 200 characters with its reason, so the contract does not.
    expect(add.safeParse([{ quadrant: 1, text: '' }]).success).toBe(true);
    expect(add.safeParse([{ quadrant: 1, text: 'x'.repeat(201) }]).success).toBe(true);
    expect(add.safeParse([{ quadrant: 1, text: 'A', id: 'p' }]).success).toBe(false);
    const move = REQUESTS.movePriority.args;
    expect(move.safeParse([{ id: 'p', to: { quadrant: 2, index: 0 } }]).success).toBe(true);
    expect(move.safeParse([{ id: 'p', to: { quadrant: 2, index: 20 } }]).success).toBe(true);
    for (const index of [-1, 0.5, 21])
      expect(move.safeParse([{ id: 'p', to: { quadrant: 2, index } }]).success, String(index)).toBe(false);
    expect(REQUESTS.setPriorityToday.args.safeParse([{ id: 'p', marked: false }]).success).toBe(true);
    expect(REQUESTS.answerPriorityDayPrompt.args.safeParse([{ choice: 'reset' }]).success).toBe(true);
    expect(REQUESTS.answerPriorityDayPrompt.args.safeParse([{ choice: 'later' }]).success).toBe(false);
    expect(REQUESTS.clearPriorityTodayMarks.args.safeParse([]).success).toBe(true);
    expect(REQUESTS.listPriorities.args.safeParse([{ day: '2026-12-01' }]).success).toBe(false);
    expect(EVENTS.onPriorityMatchingStatus.channel).toBe('brief:priority-matching-status');
  });
  it('accepts the three Prioritized sections, and only them, on every Inbox list request', () => {
    const lists = [
      [REQUESTS.listInboxConversations, { mode: 'prioritized', limit: 25 }],
      [REQUESTS.listInboxSource, { source: 'gmail', mode: 'prioritized', limit: 25 }],
      [REQUESTS.listInboxFeed, { mode: 'prioritized', limit: 25 }],
    ] as const;
    for (const [request, base] of lists) {
      for (const bucket of ['attention', 'caught-up', 'muted'])
        expect(request.args.safeParse([{ ...base, bucket }]).success).toBe(true);
      expect(request.args.safeParse([{ ...base, bucket: 'fyi' }]).success).toBe(false);
    }
  });
  it('gives every request and event its own brief: channel', () => {
    const channels = [...Object.values(REQUESTS), ...Object.values(EVENTS)].map((spec) => spec.channel);
    expect(new Set(channels).size).toBe(channels.length);
    for (const channel of channels) expect(channel).toMatch(/^brief:[a-zA-Z-]+$/);
  });

  // Value: protects=a request's options (testHook, read) can never replace the channel or argument schema it was declared with; fails_when=request() spreads its options after channel/args, or an options object carries another key, so a request answers on another channel or skips its zod check; why_new=the channel test above checks uniqueness and shape only, not that each spec keeps its declared channel; seam=none
  it('keeps each request on its declared channel, with only the declared option keys', () => {
    for (const [name, spec] of Object.entries(REQUESTS)) {
      expect(
        Object.keys(spec).filter((key) => !['channel', 'args', 'testHook', 'read', 'execution'].includes(key)),
        name,
      ).toEqual([]);
      expect(spec.channel, name).toBe(REQUEST_CHANNELS[name as keyof typeof REQUEST_CHANNELS]);
    }
  });

  it('sends every declared event from main, and only through events.ts', () => {
    const sent = new Set<string>();
    for (const { text } of backendSources)
      for (const m of text.matchAll(/\b(?:sendToWindows|send)\(\s*'(on[A-Z]\w*)'/g)) sent.add(m[1]!);
    expect(Object.keys(EVENTS).filter((name) => !sent.has(name))).toEqual([]);
    expect([...sent].filter((name) => !(name in EVENTS))).toEqual([]);
    const raw = backendSources
      .filter(
        ({ path, text }) =>
          path !== 'src/main/ipc/events.ts' && /\.send\(\s*['"`]brief:|webContents\.send\(|sender\.send\(/.test(text),
      )
      .map(({ path }) => path);
    expect(raw).toEqual([]);
  });

  it('registers IPC only through the registry', () => {
    const raw = backendSources
      .filter(
        ({ path, text }) =>
          path !== 'src/main/ipc/registry.ts' && /\bipcMain\b/.test(text) && path !== 'src/main/index.ts',
      )
      .map(({ path }) => path);
    expect(raw).toEqual([]);
    // index.ts hands ipcMain to registerAll and nothing else.
    const index = backendSources.find(({ path }) => path === 'src/main/index.ts')!.text;
    expect([...index.matchAll(/\bipcMain\b(?!,)[.\w]*/g)].map((m) => m[0]).filter((m) => m !== 'ipcMain')).toEqual([]);
    expect(raw).toEqual([]);
  });

  it('marks exactly the requests the renderer never calls as test hooks', () => {
    const hooks = Object.entries(REQUESTS)
      .filter(([, spec]) => 'testHook' in spec && spec.testHook)
      .map(([name]) => name)
      .sort();
    expect(hooks).toEqual(['chatRecentDirects', 'inboxAttentionCounts', 'listContacts', 'setPriorityContextSettings']);
    // Every other request is called by the renderer: a request declared ahead of its caller fails here.
    for (const name of Object.keys(REQUESTS)) {
      // The renderer reaches the bridge through brief() (lib/brief.ts), so a request is
      // used when brief().name (any call form, optional too) or a .name( call appears.
      const used = new RegExp(`brief(?:\\(\\))?\\.${name}\\b|\\.${name}\\(`).test(rendererText);
      expect(used, name).toBe(!hooks.includes(name));
    }
  });

  it('derives window.brief from the declaration, invoking each request on its channel', async () => {
    const { buildApi } = await import('../../../preload/index');
    const invoked: unknown[][] = [];
    const listeners = new Map<string, unknown>();
    const api = buildApi({
      invoke: (async (...args: unknown[]) => {
        invoked.push(args);
      }) as never,
      on: ((channel: string, listener: unknown) => {
        listeners.set(channel, listener);
      }) as never,
      removeListener: ((channel: string) => {
        listeners.delete(channel);
      }) as never,
    });
    expect(Object.keys(api).sort()).toEqual(
      [...Object.keys(REQUESTS), ...Object.keys(EVENTS), 'backgroundReads', 'platform'].sort(),
    );
    await api.getContact('c1');
    await api.connectConnector('gmail', { backfillDays: 30 });
    expect(invoked).toEqual([
      ['brief:getContact', 'c1'],
      ['brief:connectConnector', 'gmail', { backfillDays: 30 }],
    ]);
    const got: unknown[] = [];
    const off = api.onChatDelta((payload) => got.push(payload));
    (listeners.get('brief:chat-delta') as (e: unknown, p: unknown) => void)({}, { seq: 1 });
    expect(got).toEqual([{ seq: 1 }]);
    off();
    expect(listeners.has('brief:chat-delta')).toBe(false);
  });
});
// Media requests can identify a stored record or issued grant, never supply a file resolver.
it('media requests reject path/source objects, extra arguments and malformed grants', () => {
  expect(REQUESTS.contentMedia.args.safeParse(['r']).success).toBe(true);
  expect(REQUESTS.contentMedia.args.safeParse(['r', 'a'.repeat(64)]).success).toBe(true);
  expect(REQUESTS.contentMedia.args.safeParse(['r', undefined, 'b'.repeat(64)]).success).toBe(true);
  expect(REQUESTS.contentMedia.args.safeParse(['r', 'a'.repeat(64), 'extra']).success).toBe(false);
  expect(REQUESTS.contentMedia.args.safeParse(['r', undefined, 'b'.repeat(64), 'extra']).success).toBe(false);
  expect(
    REQUESTS.contentMedia.args.safeParse([{ recordId: 'r', path: '/private/photo', source: 'gmail' }]).success,
  ).toBe(false);
  expect(REQUESTS.contentMedia.args.safeParse(['r', '/private/photo']).success).toBe(false);
  for (const value of ['/private/photo', 'https://example.com', 'gmail'])
    expect(REQUESTS.releaseContentMedia.args.safeParse([value]).success).toBe(false);
});
it('accepts only bounded stored-ID media work, with no resolver or executable arguments', () => {
  const request = {
    grantId: 'a'.repeat(64),
    fileId: 'b'.repeat(64),
    requestId: 'c'.repeat(64),
    page: 0,
    normalize: false,
  };
  expect(REQUESTS.prepareContentMedia.args.safeParse([request]).success).toBe(true);
  for (const invalid of [
    { ...request, path: '/private/file' },
    { ...request, source: 'gmail' },
    { ...request, command: 'ffmpeg' },
    { ...request, page: 100 },
    { ...request, page: -1 },
    { ...request, page: 0.5 },
    { ...request, requestId: 'a'.repeat(65) },
    { ...request, fileId: '../file' },
  ])
    expect(REQUESTS.prepareContentMedia.args.safeParse([invalid]).success).toBe(false);
  expect(REQUESTS.openContentPdf.args.safeParse(['a'.repeat(64), 'b'.repeat(64)]).success).toBe(true);
  expect(REQUESTS.openContentPdf.args.safeParse(['a'.repeat(64), '/tmp/file.pdf']).success).toBe(false);
});

// Value: protects=every source whose records reach a Contact's history can be chosen as its tab; fails_when=a new
// source kind joins SOURCE_DESCRIPTORS but not CONTACT_INTERACTION_SOURCES, so IPC refuses its tab (as Outlook Mail
// once was); why_new=final review 2 I1; seam=the hand-kept list against the descriptors
it('names every source kind as a Contact history source except those that hold no people', () => {
  // A Teams record names no parties: Teams holds member ids, not verified addresses (unify-teams-shared-surfaces).
  const noPeople = new Set(['obsidian', 'google-drive', 'teams']);
  expect([...CONTACT_INTERACTION_SOURCES].sort()).toEqual(
    Object.keys(SOURCE_DESCRIPTORS)
      .filter((kind) => !noPeople.has(kind))
      .sort(),
  );
});
it('accepts only bounded upcoming Contact reads with one cutoff and valid time zone', () => {
  const request = REQUESTS.listContactUpcomingEvents;
  const valid = ['contact', { limit: 50, now: 1_799_366_400_000, timeZone: 'America/New_York' }];
  expect(request.execution).toBe('reader');
  expect(request.read).toBe('listContactUpcomingEvents');
  expect(request.args.safeParse(valid).success).toBe(true);
  for (const options of [
    { limit: 2, now: 1_799_366_400_000, timeZone: 'America/New_York' },
    { limit: 50, now: Number.POSITIVE_INFINITY, timeZone: 'America/New_York' },
    { limit: 50, now: 1_799_366_400_000, timeZone: 'not/a-zone' },
    { limit: 50, now: 1_799_366_400_000, timeZone: 'UTC', extra: true },
  ])
    expect(request.args.safeParse(['contact', options]).success).toBe(false);
});
it('takes a Contact history source filter only as known sources, and Contact reads only as one id', () => {
  const history = REQUESTS.listContactInteractions.args;
  expect(history.safeParse(['c1', { limit: 50, sources: ['gmail', 'whatsapp', 'slack'] }]).success).toBe(true);
  // A Contact page offers an Outlook Mail tab from its counts (R2-I1); its request must be accepted.
  expect(history.safeParse(['c1', { limit: 50, sources: ['outlook-mail'] }]).success).toBe(true);
  for (const sources of [
    ['obsidian'],
    ['gmail; DROP TABLE'],
    'gmail',
    Array(CONTACT_INTERACTION_SOURCES.length + 1).fill('gmail'),
  ])
    expect(history.safeParse(['c1', { limit: 50, sources }]).success).toBe(false);
  for (const name of ['getContactSourceCounts'] as const) {
    expect(REQUESTS[name].args.safeParse(['c1']).success).toBe(true);
    expect(REQUESTS[name].args.safeParse(['c1', 'extra']).success).toBe(false);
  }
  expect(REQUESTS.getContactInteractionText.args.safeParse(['c1', 'gmail:m1']).success).toBe(true);
  for (const bad of [['c1'], ['c1', 'gmail:m1', 'x'], ['c1', 42]])
    expect(REQUESTS.getContactInteractionText.args.safeParse(bad).success).toBe(false);
});

it('emailThreadReplyDrafts rejects more than 200 record ids and unknown keys', () => {
  const args = REQUESTS.emailThreadReplyDrafts.args;
  const ref = { source: 'gmail', accountId: 'a1', recordIds: ['gmail:m1'] };
  expect(args.safeParse([ref]).success).toBe(true);
  expect(args.safeParse([{ ...ref, recordIds: Array.from({ length: 200 }, (_, n) => `gmail:m${n}`) }]).success).toBe(
    true,
  );
  for (const bad of [
    { ...ref, recordIds: Array.from({ length: 201 }, (_, n) => `gmail:m${n}`) },
    { ...ref, recordIds: [] },
    { ...ref, source: 'slack' },
    { ...ref, generation: 1 },
    { source: 'gmail', recordIds: ['gmail:m1'] },
  ])
    expect(args.safeParse([bad]).success).toBe(false);
  expect(args.safeParse([ref, 'extra']).success).toBe(false);
  expect(REQUESTS.emailThreadReplyDrafts).toMatchObject({ execution: 'reader', read: 'threadReplyDrafts' });
});

it('rejects queries under 2 or over 256 characters', () => {
  const args = REQUESTS.emailRecipientSuggestions.args;
  const request = { query: 'an', exclude: ['ana@northwind.example'] };
  expect(args.safeParse([request]).success).toBe(true);
  expect(args.safeParse([{ query: 'a'.repeat(256), exclude: [] }]).success).toBe(true);
  expect(
    args.safeParse([{ query: 'ana', exclude: Array.from({ length: 200 }, (_, n) => `x${n}@x.example`) }]).success,
  ).toBe(true);
  for (const bad of [
    { query: 'a', exclude: [] },
    { query: 'a'.repeat(257), exclude: [] },
    { query: 'ana', exclude: Array.from({ length: 201 }, (_, n) => `x${n}@x.example`) },
    { query: 'ana' },
    { query: 'ana', exclude: [], accountId: 'a1' },
  ])
    expect(args.safeParse([bad]).success).toBe(false);
  expect(args.safeParse([request, 'extra']).success).toBe(false);
  expect(REQUESTS.emailRecipientSuggestions).toMatchObject({ execution: 'reader', read: 'emailRecipientSuggestions' });
});

it('leases conversation thumbnails for 1 to 20 stored record ids only', () => {
  const args = REQUESTS.contactMediaPreviews.args;
  expect(args.safeParse([['gmail:a', 'whatsapp:b']]).success).toBe(true);
  for (const bad of [[[]], [Array.from({ length: 21 }, (_, n) => 'r' + n)], ['gmail:a'], [[42]]])
    expect(args.safeParse(bad).success).toBe(false);
});

// Value: protects=Inbox's Unread filter is one optional boolean on the list, feed and count requests, and the count request still takes no argument; fails_when=a strict shape drops `unread`, accepts a non-boolean, or the count request requires an argument (e2e calls it bare); why_new=the filter is new; seam=none
it('takes the Inbox Unread filter only as an optional boolean on the Inbox list, feed and count requests', () => {
  const list = { source: 'slack', accountId: 'a1', limit: 50 };
  for (const unread of [true, false]) {
    expect(REQUESTS.listInboxSource.args.safeParse([{ ...list, unread }]).success).toBe(true);
    expect(REQUESTS.listInboxFeed.args.safeParse([{ limit: 50, unread }]).success).toBe(true);
    expect(REQUESTS.inboxAccountCounts.args.safeParse([{ unread }]).success).toBe(true);
  }
  expect(REQUESTS.listInboxSource.args.safeParse([list]).success).toBe(true);
  expect(REQUESTS.inboxAccountCounts.args.safeParse([]).success).toBe(true);
  expect(REQUESTS.inboxAccountCounts.args.safeParse([{}]).success).toBe(true);
  for (const unread of ['1', 1, null]) {
    expect(REQUESTS.listInboxSource.args.safeParse([{ ...list, unread }]).success).toBe(false);
    expect(REQUESTS.listInboxFeed.args.safeParse([{ limit: 50, unread }]).success).toBe(false);
    expect(REQUESTS.inboxAccountCounts.args.safeParse([{ unread }]).success).toBe(false);
  }
  expect(REQUESTS.inboxAccountCounts.args.safeParse([{ unread: true }, 'extra']).success).toBe(false);
  // Content has no Unread filter.
  expect(REQUESTS.listInspectedContent.args.safeParse([{ source: 'gmail', limit: 50, unread: true }]).success).toBe(
    false,
  );
  expect(REQUESTS.readAccountContent.args.safeParse([{ brand: 'google', key: 'key:work-id', limit: 25 }]).success).toBe(
    true,
  );
  expect(REQUESTS.readAccountContent.args.safeParse([{ brand: 'google', key: '', limit: 25 }]).success).toBe(false);
  expect(
    REQUESTS.readAccountContent.args.safeParse([{ brand: 'google', key: 'key:work-id', limit: 25, accountId: 'other' }])
      .success,
  ).toBe(false);
});

describe('Row read actions (harmonize-inbox-view-controls D7)', () => {
  const ref = { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 't' } };
  const args = (...rest: unknown[]) => REQUESTS.markInboxConversationRead.args.safeParse([ref, ...rest]).success;
  it('accepts no view, All or Starred, and refuses any other view', () => {
    expect(args()).toBe(true);
    expect(args('all')).toBe(true);
    expect(args('starred')).toBe(true);
    expect(args('drafts')).toBe(false);
  });
});

describe('Inbox filters (consolidate-inbox-filters)', () => {
  const nav = (choice: unknown, filtersShown: unknown = true, sort: unknown = 'newest') =>
    REQUESTS.setInboxNavigation.args.safeParse([{ choice, filtersShown, filtersRowShown: true, sort }]).success;
  it('accepts only the three list sorts (harmonize-inbox-view-controls D3)', () => {
    expect(nav({ kind: 'all' }, true, 'oldest')).toBe(true);
    expect(nav({ kind: 'all' }, true, 'unread')).toBe(true);
    expect(nav({ kind: 'all' }, true, 'relevance')).toBe(false);
    expect(REQUESTS.setInboxNavigation.args.safeParse([{ choice: { kind: 'all' }, filtersShown: true }]).success).toBe(
      false,
    );
  });
  it('accepts exactly the four source choices', () => {
    expect(nav({ kind: 'all' })).toBe(true);
    expect(nav({ kind: 'group', group: 'email' })).toBe(true);
    expect(nav({ kind: 'group', group: 'messaging' })).toBe(true);
    expect(nav({ kind: 'source', source: 'gmail', accountId: null })).toBe(true);
    expect(nav({ kind: 'source', source: 'slack', accountId: 'acct' })).toBe(true);
    expect(nav({ kind: 'group', group: 'mail' })).toBe(false);
    expect(nav({ kind: 'source', source: 'obsidian', accountId: null })).toBe(false);
    expect(nav({ kind: 'all', source: 'gmail' })).toBe(false);
    expect(nav({ kind: 'all' }, 'yes')).toBe(false);
    expect(REQUESTS.inboxNavigation.args.safeParse([]).success).toBe(true);
  });
  it('bounds list pages at 50, cursors at 262,144 characters, and refuses extra keys', () => {
    const page = (extra: object) =>
      REQUESTS.inboxStarred.args.safeParse([{ choice: { kind: 'all' }, ...extra }]).success;
    expect(page({ limit: 25 })).toBe(true);
    expect(page({ limit: 51 })).toBe(false);
    expect(page({ offset: 25 })).toBe(false);
    expect(page({ cursor: 'x'.repeat(262_144) })).toBe(true);
    expect(page({ cursor: 'x'.repeat(262_145) })).toBe(false);
    for (const name of ['inboxDrafts', 'inboxSent'] as const)
      expect(REQUESTS[name].args.safeParse([{ choice: { kind: 'group', group: 'email' }, limit: 25 }]).success).toBe(
        true,
      );
    expect(REQUESTS.inboxFilterCounts.args.safeParse([]).success).toBe(true);
    expect(REQUESTS.inboxFilterCounts.args.safeParse([{ unread: true }]).success).toBe(false);
  });
  // Value: protects=the done reads' arguments (add-inbox-priorities D8, task 6.4): the counts take the section's scope
  // only, and one group's done list a non-empty group id and a page of 1 to 50; fails_when=a page of 0 or 51, an empty
  // group id or an extra key reaches main; why_new=6.4 review
  it('bounds the done reads: scope only for the counts, a group id and a page of 1 to 50 for a done list', () => {
    const counts = (arg: object) => REQUESTS.listPriorityDoneCounts.args.safeParse([arg]).success;
    const list = (arg: object) =>
      REQUESTS.listPriorityDoneConversations.args.safeParse([{ groupId: 'always', limit: 50, ...arg }]).success;
    expect(counts({ source: 'gmail', unread: true })).toBe(true);
    for (const extra of [{ limit: 51 }, { limit: 0 }, { groupId: '' }, { groupId: 'always' }])
      expect(counts(extra)).toBe(false);
    expect(list({})).toBe(true);
    expect(list({ limit: 1, cursor: 'c' })).toBe(true);
    expect(list({ limit: 51 })).toBe(false);
    expect(list({ limit: 0 })).toBe(false);
    expect(list({ groupId: '' })).toBe(false);
    expect(list({ sort: 'oldest' })).toBe(false);
  });
  it('stars a validated conversation and names Mark all read jobs by uuid', () => {
    const conversation = { source: 'gmail', accountId: 'a', identity: { kind: 'native', id: 't1' } };
    expect(REQUESTS.setInboxStar.args.safeParse([{ conversation, starred: true }]).success).toBe(true);
    expect(REQUESTS.setInboxStar.args.safeParse([{ conversation, starred: 'yes' }]).success).toBe(false);
    expect(
      REQUESTS.setInboxStar.args.safeParse([{ conversation: { ...conversation, source: 'obsidian' }, starred: true }])
        .success,
    ).toBe(false);
    expect(REQUESTS.cancelInboxMarkAllRead.args.safeParse([{ jobId: 'not-a-uuid' }]).success).toBe(false);
    expect(
      REQUESTS.cancelInboxMarkAllRead.args.safeParse([{ jobId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }]).success,
    ).toBe(true);
    expect(REQUESTS.startInboxMarkAllRead.args.safeParse([{ choice: { kind: 'all' } }]).success).toBe(true);
    expect(REQUESTS.startInboxMarkAllRead.args.safeParse([{ choice: { kind: 'all' }, recordIds: ['x'] }]).success).toBe(
      false,
    );
  });
  it('declares one Inbox local event', () => {
    expect(EVENTS.onInboxLocalChanged.channel).toBe('brief:inbox-local-changed');
  });
});

describe('provider-neutral email compose', () => {
  const fields = { to: 'ana@example.com', cc: '', bcc: '', subject: 'Hi', markdown: '**Hello**' };
  it('declares compose requests as effects, and their status and quit events', () => {
    expect(COMPOSE_REQUESTS.map((name) => [name, REQUESTS[name].execution])).toEqual(
      COMPOSE_REQUESTS.map((name) => [name, 'effect']),
    );
    expect(EVENTS.onComposeStatus.channel).toBe('brief:compose-status');
    expect(EVENTS.onComposeQuit.channel).toBe('brief:compose-quit');
  });
  it('answers a quit with closed, unsaved or leave only (R76)', () => {
    for (const answer of ['closed', 'unsaved', 'leave'])
      expect(REQUESTS.composeQuitAnswer.args.safeParse([answer]).success, answer).toBe(true);
    for (const bad of [[], ['quit'], ['closed', 'extra'], [true]])
      expect(REQUESTS.composeQuitAnswer.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it('opens only a known target shape: a stored record id, or an account for a New message', () => {
    const open = REQUESTS.composeOpen.args;
    for (const kind of ['reply', 'reply-all', 'forward', 'draft'])
      expect(open.safeParse([{ kind, recordId: 'gmail:m1' }]).success, kind).toBe(true);
    expect(open.safeParse([{ kind: 'new', accountId: 'a1' }]).success).toBe(true);
    for (const bad of [
      { kind: 'new', recordId: 'gmail:m1' },
      { kind: 'reply', accountId: 'a1' },
      { kind: 'reply', recordId: '' },
      { kind: 'send', recordId: 'gmail:m1' },
      { kind: 'reply', recordId: 'gmail:m1', messageId: 'x' },
    ])
      expect(open.safeParse([bad]).success, JSON.stringify(bad)).toBe(false);
  });
  // Value: protects=the reply preview takes only a held record id and a reply kind, and is a main read, not an effect;
  // fails_when=it accepts a draft, a New message, a provider id or extra keys; why_new=composeReplyPreview
  // (edit-email-recipients D4); seam=none
  it('contract validates composeReplyPreview', () => {
    const preview = REQUESTS.composeReplyPreview;
    expect(preview.execution).toBe('main-state-read');
    for (const kind of ['reply', 'reply-all', 'forward'])
      expect(preview.args.safeParse([{ kind, recordId: 'gmail:m1' }]).success, kind).toBe(true);
    for (const bad of [
      [{ kind: 'draft', recordId: 'gmail:m1' }],
      [{ kind: 'new', accountId: 'a1' }],
      [{ kind: 'resume', composeId: 'c1' }],
      [{ kind: 'reply', recordId: '' }],
      [{ kind: 'reply', recordId: 'gmail:m1', messageId: 'native' }],
      [{ kind: 'reply', recordId: 'gmail:m1' }, 'extra'],
      [],
    ])
      expect(preview.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it('takes a revision and five bounded Markdown/header fields, and nothing else', () => {
    const save = REQUESTS.composeSave.args;
    expect(save.safeParse(['c1', 0, fields]).success).toBe(true);
    expect(save.safeParse(['c1', 1, { ...fields, markdown: 'x'.repeat(1_048_576) }]).success).toBe(true);
    for (const bad of [
      { ...fields, markdown: 'x'.repeat(1_048_577) },
      { ...fields, to: 'x'.repeat(10_001) },
      { ...fields, subject: 'x'.repeat(10_001) },
      { ...fields, attachPaths: ['/etc/passwd'] },
      { ...fields, html: '<b>x</b>' },
      { ...fields, body: 'Hello' },
      { to: 'a@b.c' },
      { ...fields, cc: 42 },
    ])
      expect(save.safeParse(['c1', 1, bad]).success).toBe(false);
    for (const bad of [-1, 1.2, Number.MAX_SAFE_INTEGER + 1])
      expect(save.safeParse(['c1', bad, fields]).success).toBe(false);
    expect(save.safeParse(['', 1, fields]).success).toBe(false);
    expect(save.safeParse(['c1', fields]).success).toBe(false);
    expect(REQUESTS.composeClose.args.safeParse(['c1']).success).toBe(true);
    expect(REQUESTS.composeClose.args.safeParse(['c1', fields]).success).toBe(false);
  });
  it('never accepts a provider id, path or HTML through a compose mutation', () => {
    for (const name of ['composeFlush', 'composeCheckSent', 'composeAbandon', 'composeDiscard'] as const) {
      expect(REQUESTS[name].args.safeParse(['c1']).success, name).toBe(true);
      expect(REQUESTS[name].args.safeParse(['c1', 'extra']).success, name).toBe(false);
      expect(REQUESTS[name].args.safeParse([{ composeId: 'c1' }]).success, name).toBe(false);
    }
    for (const name of ['composeSend', 'composePickAttachments'] as const) {
      expect(REQUESTS[name].args.safeParse(['c1', 1]).success, name).toBe(true);
      expect(REQUESTS[name].args.safeParse(['c1']).success, name).toBe(false);
      expect(REQUESTS[name].args.safeParse(['/tmp/draft', 1]).success, name).toBe(false);
    }
    expect(REQUESTS.composeResolveConflict.args.safeParse(['c1', 'load-provider', 1]).success).toBe(true);
    expect(REQUESTS.composeResolveConflict.args.safeParse(['c1', 'keep-separate', 1]).success).toBe(true);
    expect(REQUESTS.composeResolveConflict.args.safeParse(['c1', 'merge', 1]).success).toBe(false);
    expect(REQUESTS.composeCloneFrom.args.safeParse(['c1', 1, 'a2']).success).toBe(true);
    expect(REQUESTS.composeCloneFrom.args.safeParse(['c1', 1, { providerId: 'x' }]).success).toBe(false);
    expect(REQUESTS.composeRemoveAttachment.args.safeParse(['c1', 1, 'att-1']).success).toBe(true);
    expect(REQUESTS.composeRemoveAttachment.args.safeParse(['c1', 1, { path: '/tmp/a' }]).success).toBe(false);
    expect(REQUESTS.composeAccounts.args.safeParse([]).success).toBe(true);
  });
  // Value: protects=the lossy-draft choice crossing IPC as exactly Convert or a separate copy, bound to a revision;
  // fails_when=the request is missing, is not an effect, or accepts another choice, a provider id or no revision;
  // why_new=complete-uat-ws08-compose-sending 2.4 (D5, REV-08); seam=none
  it('composeResolveImport declares an effect with a strict choice enum', () => {
    const request = REQUESTS.composeResolveImport;
    expect(request.channel).toBe('brief:composeResolveImport');
    expect(request.execution).toBe('effect');
    expect(request.args.safeParse(['c1', 'convert', 2]).success).toBe(true);
    expect(request.args.safeParse(['c1', 'separate', 2]).success).toBe(true);
    for (const bad of [
      ['c1', 'continue', 2],
      ['c1', 'keep-separate', 2],
      ['c1', 'Convert', 2],
      ['c1', 'convert'],
      ['c1', 'convert', -1],
      ['c1', 'convert', 1.5],
      ['', 'convert', 2],
      ['c1', 'convert', 2, { draftId: 'r1' }],
      [{ composeId: 'c1' }, 'convert', 2],
    ])
      expect(request.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

it('repeat-uncertain without duplicateRiskApproved is refused', () => {
  const args = REQUESTS.imessageSendAction.args;
  const repeat = { action: 'repeat-uncertain', accountId: 'a', batchId: 'b', revision: 1, requestId: 'r', partId: 'p' };
  expect(args.safeParse([repeat]).success).toBe(false);
  expect(args.safeParse([{ ...repeat, duplicateRiskApproved: false }]).success).toBe(false);
  expect(args.safeParse([{ ...repeat, duplicateRiskApproved: 'true' }]).success).toBe(false);
  expect(args.safeParse([{ ...repeat, duplicateRiskApproved: true }]).success).toBe(true);
  // Only the repeat of uncertain work carries the acknowledgement.
  const retry = { ...repeat, action: 'retry' };
  expect(args.safeParse([retry]).success).toBe(true);
  expect(args.safeParse([{ ...retry, duplicateRiskApproved: true }]).success).toBe(false);
});

/** Whether a type holds a free `string` anywhere: a field that could carry a key. Literal unions and booleans do not. */
type HoldsString<T> = string extends T
  ? true
  : T extends readonly unknown[]
    ? HoldsString<T[number]>
    : T extends object
      ? { [K in keyof T]-?: HoldsString<T[K]> }[keyof T] extends false
        ? false
        : true
      : false;

// Value: protects=ask-backends "Cloud keys are saved in Settings" (self-contained-mac-install 3.3): no reply about Ask's
// keys can carry one; fails_when=a status or readiness result gains a string field; seam=the declared result types
describe('the Ask key channels', () => {
  it('return statuses only: no result holds a string that could carry a key', () => {
    expectTypeOf<HoldsString<{ status: 'saved'; key: string }>>().toEqualTypeOf<true>();
    expectTypeOf<HoldsString<RequestResult<'saveAskKey'>>>().toEqualTypeOf<false>();
    expectTypeOf<HoldsString<RequestResult<'removeAskKey'>>>().toEqualTypeOf<false>();
    expectTypeOf<HoldsString<RequestResult<'getAskBackendReadiness'>>>().toEqualTypeOf<false>();
    const keyChannels: RequestName[] = ['saveAskKey', 'removeAskKey', 'getAskBackendReadiness'];
    expect(keyChannels.map((name) => REQUESTS[name].channel)).toEqual([
      'brief:saveAskKey',
      'brief:removeAskKey',
      'brief:getAskBackendReadiness',
    ]);
  });

  it('take the key only on save, bounded, for a cloud backend', () => {
    const save = REQUESTS.saveAskKey.args;
    expect(save.safeParse([{ backend: 'anthropic', key: 'sk' }]).success).toBe(true);
    expect(save.safeParse([{ backend: 'openrouter', key: 'key-fixture' }]).success).toBe(true);
    expect(save.safeParse([{ backend: 'llmapi', key: 'k'.repeat(512) }]).success).toBe(true);
    expect(save.safeParse([{ backend: 'llmapi', key: 'k'.repeat(513) }]).success).toBe(false);
    expect(save.safeParse([{ backend: 'ollama', key: 'sk' }]).success).toBe(false);
    expect(save.safeParse([{ backend: 'anthropic', key: 'sk', echo: true }]).success).toBe(false);
    const remove = REQUESTS.removeAskKey.args;
    expect(remove.safeParse([{ backend: 'llmapi' }]).success).toBe(true);
    expect(remove.safeParse([{ backend: 'openrouter' }]).success).toBe(true);
    expect(remove.safeParse([{ backend: 'llmapi', key: 'sk' }]).success).toBe(false);
    expect(REQUESTS.saveAskKey.execution).toBe('effect');
    expect(REQUESTS.removeAskKey.execution).toBe('effect');
  });
});

// Value: protects=profile-compatibility "Preferences read forward to version 24" (simplify-ai-provider-settings D1):
// Settings saves one Matching model per vendor and a Shortlist model, never a route of its own; fails_when=the patch
// accepts a reranker or classifier route, a kind for a vendor other than OpenRouter, or the retired Bonsai id;
// seam=the setLlmSettings argument schema
describe('the AI settings patch', () => {
  it('llm patch accepts matchingModels and shortlistModel and rejects priorityClassifier', () => {
    const patch = REQUESTS.setLlmSettings.args;
    const ok = (value: unknown) => patch.safeParse([value]).success;
    expect(
      ok({
        ask: { backend: 'ollama', models: { ollama: 'qwen3:14b' } },
        matchingModels: {
          openrouter: { id: 'x/y', kind: 'chat' },
          anthropic: 'claude-haiku-5-5',
          openai: null,
          ollama: 'gemma4:12b',
          llmapi: 'jev-latest',
        },
        shortlistModel: 'mongodb/rerank-3',
        priorityMatchingConsent: true,
      }),
    ).toBe(true);
    expect(ok({ matchingModels: { openrouter: null }, shortlistModel: null })).toBe(true);
    expect(
      ok({ priorityClassifier: { provider: 'openrouter', kind: 'decision', model: '~typesafe/jev-latest' } }),
    ).toBe(false);
    expect(ok({ priorityReranker: { provider: 'openrouter', model: 'mongodb/rerank-2.5-lite' } })).toBe(false);
    expect(ok({ matchingModels: { openrouter: { id: 'x/y', kind: 'rerank' } } })).toBe(false);
    expect(ok({ matchingModels: { openrouter: 'x/y' } })).toBe(false);
    expect(ok({ matchingModels: { anthropic: { id: 'claude-sonnet-5', kind: 'chat' } } })).toBe(false);
    expect(ok({ matchingModels: { llamacpp: 'Ternary-Bonsai-2-27B' } })).toBe(false);
    expect(ok({ shortlistModel: 'llmapi/a-reranker' })).toBe(false);
    expect(ok({ ask: { backend: 'llamacpp' } })).toBe(false);
    expect(ok({ ask: { models: { llamacpp: 'Ternary-Bonsai-2-27B' } } })).toBe(false);
  });
});

// Value: protects=add-browser-session-sources D1 "endpoint passed only in the run spec": the DevTools endpoint of
// the Brief-owned Chrome never reaches the renderer; fails_when=a renderer-facing type gains an `endpoint` field;
// seam=the renderer-facing sources (src/shared/web and the preload)
describe('the browser session endpoint stays out of the renderer', () => {
  const declaresEndpoint = (text: string): boolean => /(^|[\s{;,(])['"]?endpoint['"]?\??\s*:/m.test(text);

  it('finds a declared endpoint field in a type or a schema', () => {
    expect(declaresEndpoint('interface X { endpoint: string }')).toBe(true);
    expect(declaresEndpoint('type X = { a: 1; endpoint?: string }')).toBe(true);
    expect(declaresEndpoint("z.object({ 'endpoint': z.string() })")).toBe(true);
    expect(declaresEndpoint('// serves no decisions endpoint, so')).toBe(false);
  });

  it('no renderer-facing type or schema has an endpoint field', () => {
    const rendererFacing = ['shared/web', 'preload']
      .flatMap((dir) => sources(join(ROOT, 'src', dir)))
      .filter((path) => declaresEndpoint(stripComments(readFileSync(path, 'utf8'))))
      .map((path) => relative(ROOT, path).replaceAll('\\', '/'));
    expect(rendererFacing).toEqual([]);
  });
});
it('accepts inactive key-only saves and refuses invalid provider edits', () => {
  const base = { vendor: 'openai', active: 'openrouter', expected: { key: 'missing:0' } };
  const valid = { ...base, credential: { action: 'set', key: 'key' } };
  const schema = REQUESTS.saveProviderSettings.args;
  expect(schema.safeParse([valid]).success).toBe(true);
  expect(schema.safeParse([{ ...valid, vision: { enabled: true, model: 'test' } }]).success).toBe(false);
  expect(schema.safeParse([{ ...valid, credential: { action: 'set', key: '  ' } }]).success).toBe(false);
  expect(schema.safeParse([{ ...valid, unexpected: true }]).success).toBe(false);
});
