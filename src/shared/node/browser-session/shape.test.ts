import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from './errors';
import type { InPageResponse } from './observe';
import { classifyResponse, parseItems, parseShape, type SignedOutSignals } from './shape';

const PAGES = join(__dirname, 'testing', 'pages', 'shape');
const page = (name: string): InPageResponse => ({
  status: 200,
  json: null,
  text: readFileSync(join(PAGES, name), 'utf8'),
});
const json = (status: number, body: unknown): InPageResponse => ({ status, json: body, text: null });

/** The signals of a fixture provider: a 401, a Slack-like error field, and the texts of its sign-in pages. */
const SIGNALS: SignedOutSignals = {
  jsonError: { field: 'error', signedOut: ['invalid_auth', 'not_authed'], throttled: ['ratelimited'] },
  pageTexts: ['Sign in to continue', 'Verify it’s you'],
};

describe('classifyResponse', () => {
  it('gives sign-in-needed for a signed-out page, an HTTP 401 and a challenge page', () => {
    expect(classifyResponse(page('signed-out.html'), SIGNALS)).toBe('sign-in-needed');
    expect(classifyResponse(json(401, { error: 'unauthorized' }), SIGNALS)).toBe('sign-in-needed');
    expect(classifyResponse(page('challenge.html'), SIGNALS)).toBe('sign-in-needed');
    expect(classifyResponse(json(200, { ok: false, error: 'invalid_auth' }), SIGNALS)).toBe('sign-in-needed');
  });

  it('takes more signed-out statuses from the provider', () => {
    expect(classifyResponse(json(403, {}), SIGNALS)).toBe('transient');
    expect(classifyResponse(json(403, {}), { ...SIGNALS, statuses: [401, 403] })).toBe('sign-in-needed');
  });

  it('gives throttled for an HTTP 429 and for a throttle error field', () => {
    expect(classifyResponse(json(429, {}), SIGNALS)).toBe('throttled');
    expect(classifyResponse(json(200, { ok: false, error: 'ratelimited' }), SIGNALS)).toBe('throttled');
  });

  it('gives transient for a server error, a timeout and no response', () => {
    for (const status of [0, 408, 500, 502, 503])
      expect(classifyResponse(json(status, null), SIGNALS)).toBe('transient');
  });

  it('gives ok for a normal answer, also one whose form is wrong: the shape check decides that', () => {
    expect(classifyResponse(json(200, { ok: true, items: [] }), SIGNALS)).toBe('ok');
    expect(classifyResponse(json(200, { unexpected: 1 }), SIGNALS)).toBe('ok');
    expect(classifyResponse({ status: 200, json: null, text: 'plain body' }, SIGNALS)).toBe('ok');
  });
});

const PAGE = z.object({
  items: z.array(z.object({ id: z.string(), kind: z.enum(['message', 'event']) })),
  next: z.string().nullable(),
});

describe('parseShape', () => {
  it('returns the value when it has the expected form', () => {
    const value = { items: [{ id: 'a', kind: 'message' }], next: null };
    expect(parseShape(PAGE, value, 'fixture.list')).toEqual(value);
  });

  it('throws BrowserNeedsUpdateError for a malformed body, with no page content in the error', () => {
    const malformed = { items: [{ id: 'a', kind: 'PAGE-CONTENT-4f2a private subject' }], next: 7 };
    let thrown: unknown;
    try {
      parseShape(PAGE, malformed, 'fixture.list');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BrowserNeedsUpdateError);
    const error = thrown as BrowserNeedsUpdateError;
    expect(error.code).toBe('source-needs-update');
    expect(error.where).toBe('fixture.list');
    const everything = `${error.message}\n${error.stack}\n${JSON.stringify(error)}\n${String(error.cause ?? '')}`;
    expect(everything).not.toContain('PAGE-CONTENT');
    expect(everything).not.toContain('private subject');
  });

  it('keeps only a safe label as where', () => {
    const error = (() => {
      try {
        parseShape(PAGE, null, 'mail <b>Subject: hello</b>');
      } catch (e) {
        return e as BrowserNeedsUpdateError;
      }
      throw new Error('no error');
    })();
    expect(error.where).toBe('unknown');
    expect(error.message).not.toContain('Subject');
  });
});

describe('the two failure kinds', () => {
  it('carry fixed codes and messages with no page content', () => {
    const signedOut = new BrowserSignInNeededError();
    expect(signedOut.code).toBe('sign-in-needed');
    expect(signedOut.name).toBe('BrowserSignInNeededError');
    const changed = new BrowserNeedsUpdateError('gmail.thread');
    expect(changed.code).toBe('source-needs-update');
    expect(changed.name).toBe('BrowserNeedsUpdateError');
    expect(changed.message).toContain('gmail.thread');
  });
});

describe('a collector that validates before it yields', () => {
  /** A small generator in the form every collector takes: validate the whole page, then emit its envelopes. */
  async function* collect(pages: readonly unknown[]): AsyncGenerator<{ id: string }> {
    for (const raw of pages) {
      const valid = parseShape(PAGE, raw, 'fixture.list');
      for (const item of valid.items) yield { id: item.id };
    }
  }

  async function drain(pages: readonly unknown[]): Promise<{ emitted: string[]; error: unknown }> {
    const emitted: string[] = [];
    try {
      for await (const envelope of collect(pages)) emitted.push(envelope.id);
      return { emitted, error: null };
    } catch (error) {
      return { emitted, error };
    }
  }

  it('emits 0 envelopes for a malformed page', async () => {
    const malformed = {
      items: [{ id: 'a', kind: 'message' }, { id: 'b', kind: 'message' }, { kind: 'message' }],
      next: null,
    };
    const { emitted, error } = await drain([malformed]);
    expect(emitted).toEqual([]);
    expect(error).toBeInstanceOf(BrowserNeedsUpdateError);
  });

  it('keeps the envelopes of the valid pages before a malformed one', async () => {
    const good = { items: [{ id: 'a', kind: 'message' }], next: 'p2' };
    const { emitted, error } = await drain([good, { items: 'none', next: null }]);
    expect(emitted).toEqual(['a']);
    expect(error).toBeInstanceOf(BrowserNeedsUpdateError);
  });
});

// Value: protects=1 odd element of a list no longer fails the whole page, and a list of another form still stops the
// account; fails_when=a bad element throws, is dropped without a trace, or a changed frame passes;
// why_new=make-source-imports-resilient 1.3 (D2); seam=none
describe('parseItems', () => {
  const Message = z.object({ id: z.string(), kind: z.literal('message') });
  const keyOf = (raw: unknown): string | null =>
    raw !== null && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string'
      ? (raw as { id: string }).id
      : null;
  const flat = {
    frame: z.object({ items: z.array(z.unknown()), next: z.string().nullable() }),
    items: (frame: { items: unknown[]; next: string | null }) => frame.items,
    item: Message,
    key: keyOf,
  };

  it('throws BrowserNeedsUpdateError for a frame of another form', () => {
    expect(() => parseItems(flat, { items: 'none', next: null }, 'fixture.list')).toThrow(BrowserNeedsUpdateError);
    expect(() => parseItems(flat, { messages: [], next: null }, 'fixture.list')).toThrow(BrowserNeedsUpdateError);
  });

  it('returns 49 items and 1 bad entry with its index and key for 1 bad element of 50', () => {
    const items: unknown[] = Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, kind: 'message' }));
    items[17] = { id: 'm17', kind: 'note' };
    const result = parseItems(flat, { items, next: 'p2' }, 'fixture.list');
    expect(result.items).toHaveLength(49);
    expect(result.items.map((m) => m.id)).not.toContain('m17');
    expect(result.bad).toEqual([{ index: 17, key: 'm17' }]);
    expect(result.frame.next).toBe('p2');
  });

  it('finds the elements of a nested answer through items', () => {
    const nested = {
      frame: z.object({ data: z.object({ thread: z.object({ messages: z.array(z.unknown()) }) }) }),
      items: (frame: { data: { thread: { messages: unknown[] } } }) => frame.data.thread.messages,
      item: Message,
      key: keyOf,
    };
    const result = parseItems(
      nested,
      {
        data: {
          thread: {
            messages: [
              { id: 'a', kind: 'message' },
              { id: 'b', kind: 'message' },
            ],
          },
        },
      },
      'fixture.thread',
    );
    expect(result.items.map((m) => m.id)).toEqual(['a', 'b']);
    expect(result.bad).toEqual([]);
  });

  it('gives key null for a bad element with no id', () => {
    const result = parseItems(flat, { items: [{ kind: 'message' }, null, 7], next: null }, 'fixture.list');
    expect(result.items).toEqual([]);
    expect(result.bad).toEqual([
      { index: 0, key: null },
      { index: 1, key: null },
      { index: 2, key: null },
    ]);
  });

  it('never throws for bad elements, also when the key reader throws or gives an empty id', () => {
    const throwing = {
      ...flat,
      key: (raw: unknown): string | null => {
        if (raw === null) throw new TypeError('no id');
        return (raw as { id?: string }).id ?? '';
      },
    };
    const result = parseItems(throwing, { items: [null, { kind: 'message' }], next: null }, 'fixture.list');
    expect(result.bad).toEqual([
      { index: 0, key: null },
      { index: 1, key: null },
    ]);
  });
});
