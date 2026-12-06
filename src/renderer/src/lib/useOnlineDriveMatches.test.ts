// @vitest-environment jsdom
/** Online Drive matches (search-ask-together): one settled query at a time; a late reply is ignored; opening resolves first. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DRIVE_SEARCH_DELAY_MS, useOnlineDriveMatches, type OnlineDriveMatches } from './useOnlineDriveMatches.js';
import type { DriveOnlineSearchResult } from '../../../shared/web/googleDriveSearch.js';
import { setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let latest: OnlineDriveMatches;
const pending = new Map<string, (r: DriveOnlineSearchResult) => void>();
const brief = {
  onlineDriveSearch: vi.fn((q: string) => new Promise<DriveOnlineSearchResult>((resolve) => pending.set(q, resolve))),
  cancelOnlineDriveSearch: vi.fn(async () => undefined),
  cancelDriveHit: vi.fn(async () => undefined),
  resolveDriveHit: vi.fn(async () => 'google-drive:rec'),
  openExternal: vi.fn(async () => undefined),
};
function Probe({ query, enabled }: { query: string; enabled: boolean }): null {
  latest = useOnlineDriveMatches(query, enabled);
  return null;
}
const render = (query: string, enabled = true) =>
  act(() => root.render(React.createElement(Probe, { query, enabled })));
const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
const hit = {
  accountId: 'a',
  fileId: 'f',
  recordId: null,
  title: 'F',
  mimeType: 'x',
  webViewLink: 'https://drive.google.com/f',
  ownerNames: [],
  modifiedAt: null,
};

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  pending.clear();
  Object.values(brief).forEach((f) => f.mockClear());
  setBriefForTests(brief);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('useOnlineDriveMatches', () => {
  it('sends only the settled query, cancels the older request, and ignores its late reply', async () => {
    render('bud');
    await wait(50);
    render('budget');
    expect(brief.cancelOnlineDriveSearch).toHaveBeenCalled();
    await wait(DRIVE_SEARCH_DELAY_MS + 20);
    expect(brief.onlineDriveSearch.mock.calls).toEqual([['budget']]);
    await act(async () => pending.get('budget')!({ status: 'ok', hits: [hit] }));
    expect(latest.resultQuery).toBe('budget');
    expect(latest.status).toBe('ok');
    render('budget v3');
    expect(latest.result).toBeNull();
    // The last known coverage stays, so the disclosure line does not flicker.
    expect(latest.status).toBe('ok');
  });

  it('sends nothing while disabled', async () => {
    render('budget', false);
    await wait(DRIVE_SEARCH_DELAY_MS + 20);
    expect(brief.onlineDriveSearch).not.toHaveBeenCalled();
  });

  it('opens a match through its record when Brief has one, else resolves, else the browser', async () => {
    render('budget');
    const onRecord = vi.fn();
    await act(async () => latest.open({ ...hit, recordId: 'google-drive:known' }, onRecord));
    expect(onRecord).toHaveBeenCalledWith('google-drive:known');
    await act(async () => latest.open(hit, onRecord));
    expect(onRecord).toHaveBeenLastCalledWith('google-drive:rec');
    brief.resolveDriveHit.mockResolvedValueOnce(null as unknown as string);
    await act(async () => latest.open(hit, onRecord));
    expect(brief.openExternal).toHaveBeenCalledWith('https://drive.google.com/f');
  });
});
