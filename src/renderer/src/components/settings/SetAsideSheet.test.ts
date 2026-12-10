// @vitest-environment jsdom
/**
 * The set-aside list of 1 app of 1 account (clarify-source-connection-settings D7, SBA "Set-aside parts are shown on
 * their app's row"): the action on the app row opens a Sheet with 1 line for each part.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOURCE_FAILURE_CODES, failureScope } from '../../../../shared/web/sourceFailureCodes';
import { SET_ASIDE_KINDS, type SetAsideEntry } from '../../../../shared/web/setAsideKinds';
import { setBriefForTests } from '../../lib/brief.js';
import { SetAsideSheet, type SetAsideSheetProps } from './SetAsideSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setBriefForTests(null);
  vi.restoreAllMocks();
});

const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 3_600_000;
/** An id of the provider that the list must never show, as if a read gave it by mistake. */
const PROVIDER_ID = 'AAMkADc3MWUyMGQ5LTQ1ZTQtNGIwZC04';

function show(over: Partial<SetAsideSheetProps> = {}): SetAsideSheetProps {
  const props: SetAsideSheetProps = {
    source: 'outlook-mail',
    appName: 'Outlook Mail',
    accountId: 'acct-1',
    counts: { thread: 2 },
    testId: 'row-set-aside',
    now: NOW,
    ...over,
  };
  act(() => root.render(React.createElement(SetAsideSheet, props)));
  return props;
}
/** Gives `brief().sourceSetAside` the entries, each with a provider id that the page must not show. */
function serve(entries: SetAsideEntry[]): ReturnType<typeof vi.fn> {
  const read = vi.fn(async () => entries.map((e) => ({ ...e, key: PROVIDER_ID })));
  setBriefForTests({ sourceSetAside: read });
  return read;
}
const q = <T extends Element = HTMLElement>(id: string): T | null => document.querySelector<T>(`[data-testid="${id}"]`);
async function open(): Promise<void> {
  await act(async () => q<HTMLButtonElement>('row-set-aside')!.click());
}

// Value: protects=the Sheet lists each set-aside part with its kind, reason, first failure and next try, and never
// shows a provider id or a code (CSCS 4.4, SBA "Set-aside parts are shown on their app's row"); fails_when=a line
// loses a fact, a code or id reaches the page, the list is read before the action, or focus is lost on close;
// why_new=clarify-source-connection-settings 4.4; seam=brief().sourceSetAside
describe('SetAsideSheet', () => {
  it('offers "Show the 2", or "Show it" for 1 part', () => {
    show();
    const trigger = q<HTMLButtonElement>('row-set-aside')!;
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.textContent).toBe('Show the 2');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    show({ counts: { thread: 1 } });
    expect(q('row-set-aside')!.textContent).toBe('Show it');
    show({ counts: { message: 1, attachment: 2 } });
    expect(q('row-set-aside')!.textContent).toBe('Show the 3');
  });

  it('reads the list when it opens, and gives 1 line for each part: kind, reason, first failure and next try', async () => {
    const read = serve([
      {
        kind: 'thread',
        reasonCode: 'outlook-mail-conversation-unavailable',
        firstFailedAt: NOW - 3 * 24 * HOUR,
        nextTryAt: NOW + 2 * HOUR,
      },
      {
        kind: 'thread',
        reasonCode: 'outlook-mail-conversation-unavailable',
        firstFailedAt: NOW - 30_000,
        nextTryAt: NOW,
      },
    ]);
    show();
    expect(read).not.toHaveBeenCalled();
    expect(q('row-set-aside-sheet')).toBeNull();
    await open();
    expect(read).toHaveBeenCalledWith('acct-1');
    const sheet = q('row-set-aside-sheet')!;
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(sheet.querySelector('h2')!.textContent).toBe('Outlook Mail: 2 conversations set aside');
    const lines = [...sheet.querySelectorAll('[data-testid="row-set-aside-list"] > li')];
    expect(lines.map((li) => [...li.querySelectorAll('p')].map((p) => p.textContent))).toEqual([
      ['Conversation', 'Outlook could not give 1 conversation.', 'First failed 3d ago. Brief tries it again in 2h.'],
      [
        'Conversation',
        'Outlook could not give 1 conversation.',
        'First failed just now. Brief tries it again at the next check.',
      ],
    ]);
  });

  it('says in plain words that a part with no next try is not tried again', async () => {
    serve([
      { kind: 'message', reasonCode: 'gmail-message-unreadable', firstFailedAt: NOW - 2 * HOUR, nextTryAt: null },
    ]);
    show({ source: 'gmail', appName: 'Gmail', counts: { message: 1 } });
    await open();
    expect(q('row-set-aside-list')!.textContent).toContain(
      'First failed 2h ago. Brief cannot try this one again. It leaves the list after 30 days.',
    );
  });

  it('shows a loading state while it reads, and a plain failure when the read fails', async () => {
    let finish: (entries: SetAsideEntry[]) => void = () => undefined;
    setBriefForTests({ sourceSetAside: () => new Promise<SetAsideEntry[]>((resolve) => (finish = resolve)) });
    show();
    await open();
    expect(q('row-set-aside-loading')!.textContent).toBe('Reading the list…');
    expect(q('row-set-aside-list')).toBeNull();
    await act(async () => finish([]));
    expect(q('row-set-aside-loading')).toBeNull();
    expect(q('row-set-aside-empty')!.textContent).toBe('Nothing is set aside now.');

    setBriefForTests({
      sourceSetAside: async () => {
        throw new Error('outlook-mail-conversation-unavailable at /Users/someone/brief.db');
      },
    });
    act(() => root.render(null));
    show({ testId: 'other-set-aside' });
    await act(async () => q<HTMLButtonElement>('other-set-aside')!.click());
    const failed = q('other-set-aside-failed')!;
    expect(failed.textContent).toBe('Brief could not read the list. Close this and try again.');
    expect(q('other-set-aside-sheet')!.textContent).not.toMatch(/outlook-mail|brief\.db/);
  });

  it('shows no id and no code for any item code of the catalog', async () => {
    const codes = Object.keys(SOURCE_FAILURE_CODES).filter((code) => failureScope(code) === 'item');
    expect(codes.length).toBeGreaterThan(0);
    serve(
      codes.map((reasonCode, i) => ({
        kind: SET_ASIDE_KINDS[i % SET_ASIDE_KINDS.length]!,
        reasonCode,
        firstFailedAt: NOW - HOUR,
        nextTryAt: i % 2 ? null : NOW + HOUR,
      })),
    );
    show({ counts: { thread: codes.length } });
    await open();
    const text = q('row-set-aside-sheet')!.textContent!;
    expect(q('row-set-aside-list')!.children).toHaveLength(codes.length);
    expect(text).not.toContain(PROVIDER_ID);
    for (const code of codes) expect(text, code).not.toContain(code);
  });

  it('returns focus to its trigger when it closes', async () => {
    serve([]);
    show();
    await open();
    expect(q('row-set-aside-sheet')).not.toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close panel"]')!.click());
    // The Sheet moves focus back after the close, in the next task.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(q('row-set-aside-sheet')).toBeNull();
    expect(document.activeElement).toBe(q('row-set-aside'));
  });
});
