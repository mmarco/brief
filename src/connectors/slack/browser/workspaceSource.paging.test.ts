import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { SlackError } from '../errors';
import { createSlackBrowserWorkspaceSource } from './workspaceSource';

/**
 * The paging of the Slack browser source against a fake app session: each answer comes from the test, so no page and
 * no browser is needed. The fixture-page tests (workspaceSource.test.ts) cover the page itself.
 */
const fake = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; form: Readonly<Record<string, string>> }>,
  answer: (_method: string, _form: Readonly<Record<string, string>>): unknown => ({ ok: true }),
}));

vi.mock('./app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./app')>();
  return {
    ...actual,
    createSlackAppSession: () => ({
      api: async (method: string, form: Readonly<Record<string, string>> = {}) => {
        fake.calls.push({ method, form });
        // A loop that never ends fails the test instead of hanging it.
        if (fake.calls.length > 50) throw new Error('too many calls');
        const answer = fake.answer(method, form);
        if (answer instanceof Error) throw answer;
        return answer as Record<string, unknown>;
      },
      fetchFile: async () => Buffer.alloc(0),
      postOnce: async () => {
        throw new Error('no write in a read test');
      },
    }),
  };
});

const PACE = { history: 40, files: 20, search: 10, meta: 30 };
const pacer: Pacer = { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined };

function source() {
  return createSlackBrowserWorkspaceSource({} as Page, {
    origins: {} as ProviderOriginSet,
    pacer,
    signal: new AbortController().signal,
    team: 'T0001',
    user: 'U0001',
    sleep: async () => undefined,
  });
}

const methods = (name: string) => fake.calls.filter((c) => c.method === name);

beforeEach(() => {
  fake.calls.length = 0;
  fake.answer = () => ({ ok: true });
});

describe('Slack browser source: thread-reply search pages', () => {
  /** A search answer of `pages` pages: page n holds one reply, newest first. */
  const searchPages =
    (pages: number) =>
    (method: string, form: Readonly<Record<string, string>>): unknown => {
      if (method !== 'search.messages') throw new Error(`unexpected ${method}`);
      const page = Number(form.page ?? '1');
      return {
        ok: true,
        messages: {
          matches: [
            {
              channel: { id: 'C1001' },
              ts: `17000009${String(100 - page).padStart(2, '0')}.000000`,
              thread_ts: '1690000000.000000',
            },
          ],
          paging: { count: 1, total: pages, page, pages },
        },
      };
    };

  // Value: protects=a sweep's mark never moves past replies it did not read; fails_when=the sweep reads one search page
  // and reports `ok` while Slack lists more pages; why_new=second review pass 2026-12-07; seam=fake Slack app session
  it('reads every page of the search and reports each hit', async () => {
    fake.answer = searchPages(3);
    const s = source();
    await s.searchThreadReplies([{ conversation: 'C1001', after_ts: '1690000000.000000' }], PACE);
    expect(methods('search.messages').map((c) => c.form.page ?? '1')).toEqual(['1', '2', '3']);
    const view = s.view();
    expect(view.sweepHits('C1001', '')).toHaveLength(3);
    expect(view.sweepStates(['C1001'])).toEqual([
      expect.objectContaining({ status: 'ok', pages: 3, newest_hit_ts: '1700000999.000000' }),
    ]);
  });

  // Value: protects=a search with more pages than one sweep reads keeps the sweep's point; fails_when=the sweep reports
  // `ok` after its page bound; why_new=second review pass 2026-12-07; seam=fake Slack app session
  it('does not report ok when the search has more pages than one sweep reads', async () => {
    fake.answer = searchPages(40);
    const s = source();
    await s.searchThreadReplies([{ conversation: 'C1001', after_ts: '1690000000.000000' }], PACE);
    const [state] = s.view().sweepStates(['C1001']);
    expect(state?.status).toBe('error');
    expect(methods('search.messages').length).toBeLessThan(40);
  });
});

describe('Slack browser source: walk pages and their threads', () => {
  const message = (ts: string, replies = 0) => ({
    ts,
    user: 'U0002',
    text: 'x',
    ...(replies ? { thread_ts: ts, reply_count: replies } : {}),
  });

  // Value: protects=a page's threads are read before the walk's mark passes the page; fails_when=a rate pause during a
  // page's replies leaves the mark at that page's oldest message, so a later walk starts below its unread threads;
  // why_new=second review pass 2026-12-07; seam=fake Slack app session
  it('keeps the walk mark above a page whose thread replies were cut short', async () => {
    fake.answer = (method, form) => {
      if (method === 'conversations.replies') return new SlackError('slack-rate-paused');
      if (method !== 'conversations.history') throw new Error(`unexpected ${method}`);
      return form.cursor
        ? { ok: true, messages: [message('1700000200.000000', 1)], has_more: false }
        : {
            ok: true,
            messages: [message('1700000300.000000')],
            has_more: true,
            response_metadata: { next_cursor: 'c1' },
          };
    };
    const s = source();
    await expect(s.walk([{ id: 'C1001', since: '0' }], PACE)).rejects.toBeInstanceOf(SlackError);
    expect(s.view().walkedOldest('C1001', '0', null)).toBe('1700000300.000000');
  });
});

describe('Slack browser source: a cursor that repeats', () => {
  const stuck = (messages: unknown[]) => ({
    ok: true,
    messages,
    has_more: true,
    response_metadata: { next_cursor: 'same' },
  });

  // Value: protects=a history walk ends when Slack repeats a cursor, as a failure of that 1 conversation, and the walk
  // goes on with the next one (make-source-imports-resilient 9.2); fails_when=the walk asks for the same page until it
  // yields or aborts, or the repeated cursor stops the account; why_new=second review pass 2026-12-07; seam=fake Slack
  // app session
  it('a walk whose history repeats a cursor sets that conversation aside and walks the next one', async () => {
    fake.answer = (method, form) => {
      if (method === 'users.info') return new SlackError('slack-forbidden');
      if (method !== 'conversations.history') throw new Error(`unexpected ${method}`);
      return form.channel === 'C1001'
        ? stuck([{ ts: '1700000300.000000', user: 'U0002', text: 'x' }])
        : { ok: true, messages: [{ ts: '1700000400.000000', user: 'U0002', text: 'y' }], has_more: false };
    };
    const errors: unknown[] = [];
    const done: string[] = [];
    await source().walk(
      [
        { id: 'C1001', since: '0' },
        { id: 'C1002', since: '0' },
      ],
      PACE,
      {
        onConversationError: (e) => void errors.push(e),
        onProgress: (p) => void (p.phase === 'conversation' && done.push(p.conversationId!)),
      },
    );
    expect(errors).toEqual([{ conversationId: 'C1001', code: 'slack-conversation-unreadable' }]);
    expect(done).toEqual(['C1002']);
    expect(methods('conversations.history').filter((c) => c.form.channel === 'C1001')).toHaveLength(2);
  });

  // Value: protects=a replies read ends when Slack repeats a cursor; fails_when=the read asks for the same page until
  // it yields or aborts; why_new=second review pass 2026-12-07; seam=fake Slack app session
  it('a thread whose replies repeat a cursor needs an update', async () => {
    fake.answer = (method) => {
      if (method !== 'conversations.replies') throw new Error(`unexpected ${method}`);
      return stuck([{ ts: '1700000300.000000', user: 'U0002', text: 'x', thread_ts: '1700000300.000000' }]);
    };
    await expect(
      source().readThreadReplies([{ conversation: 'C1001', thread_ts: '1700000300.000000', since: '' }], PACE),
    ).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(methods('conversations.replies')).toHaveLength(2);
  });
});

describe('Slack browser source: an answer without has_more', () => {
  // Value: protects=a walk reads every page that Slack's cursor names; fails_when=an answer with a next_cursor and no
  // has_more ends the walk, and the driver marks the window reached above unread messages; why_new=second review pass
  // 2026-12-07; seam=fake Slack app session
  it('a walk follows a next_cursor when the answer has no has_more', async () => {
    fake.answer = (method, form) => {
      if (method === 'users.info') return new SlackError('slack-forbidden');
      if (method !== 'conversations.history') throw new Error(`unexpected ${method}`);
      return form.cursor
        ? { ok: true, messages: [{ ts: '1700000200.000000', text: 'x' }], response_metadata: { next_cursor: '' } }
        : { ok: true, messages: [{ ts: '1700000300.000000', text: 'x' }], response_metadata: { next_cursor: 'c1' } };
    };
    const s = source();
    await s.walk([{ id: 'C1001', since: '0' }], PACE);
    expect(methods('conversations.history')).toHaveLength(2);
    expect(s.view().walkedOldest('C1001', '0', null)).toBe('1700000200.000000');
  });
});
