// @vitest-environment jsdom
/**
 * Delete from Brief (retain-deleted-source-records section 9): exact labels, the confirmation's scope and preserved
 * boundary, Cancel, a stale preview, keyboard focus, the cleanup readback with Retry, and the one shared status mapping.
 */
import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../lib/brief.js';
import {
  SourceRecordDelete,
  SourceRecordPurgeStatus,
  deleteConfirmationCopy,
  purgeProgressText,
} from './SourceRecordDelete.js';
import { SOURCE_STATUS_LABELS, SourceStatusBadge, SourceStatusNote, sourceStatusLabel } from './SourceStatus.js';
import type { RecordDeletePreview, RecordPurgeProgress } from '../../../shared/web/sourceLifecycle.js';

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
  setBriefForTests(null);
  vi.restoreAllMocks();
});
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const preview = (over: Partial<RecordDeletePreview> = {}): RecordDeletePreview => ({
  recordId: 'gmail:r1',
  token: 't1',
  versionCount: 2,
  evidenceCount: 1,
  ownedFileCount: 1,
  source: 'gmail',
  accountLabel: 'me@example.com',
  ...over,
});
const buttonNamed = (name: string, scope: ParentNode = document): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const dialog = (): HTMLElement | null => document.querySelector('[data-testid="source-record-delete-dialog"]');

describe('SourceRecordDelete', () => {
  it('names the record, its source and account, everything removed and what remains; Cancel changes nothing', async () => {
    const api = {
      sourceRecordDeletePreview: vi.fn(async () => preview()),
      sourceRecordDelete: vi.fn(),
      onSourceDataChanged: () => () => undefined,
    };
    setBriefForTests(api);
    const onAccepted = vi.fn();
    act(() =>
      root.render(
        React.createElement(SourceRecordDelete, { recordId: 'gmail:r1', onAccepted, title: 'Quarterly plan' }),
      ),
    );
    const trigger = buttonNamed('Delete from Brief', host)!;
    expect(trigger.disabled).toBe(false);
    act(() => trigger.click());
    await settle();
    const confirmText = dialog()!.textContent!;
    expect(dialog()!.getAttribute('role')).toBe('alertdialog');
    expect(confirmText).toContain('Delete “Quarterly plan” from Brief?');
    expect(confirmText).toContain('Gmail · me@example.com');
    expect(confirmText).toContain('all retained versions');
    expect(confirmText).toContain('2 retained versions');
    expect(confirmText).toContain('1 file Brief copied');
    expect(confirmText).toContain('Ask source evidence');
    expect(confirmText).toContain('The original in Gmail is unchanged');
    expect(confirmText).toContain('Saved questions and answers remain');
    expect(confirmText).toContain('Deleted from Brief');
    expect(api.sourceRecordDeletePreview).toHaveBeenCalledWith({ recordId: 'gmail:r1' });
    // Focus is inside the confirmation for keyboard users.
    expect(dialog()!.contains(document.activeElement)).toBe(true);

    act(() => buttonNamed('Cancel', dialog()!)!.click());
    await settle();
    expect(dialog()).toBeNull();
    expect(api.sourceRecordDelete).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('a record that changed after the preview asks for confirmation of the refreshed scope', async () => {
    const previews = [preview(), preview({ token: 't2', versionCount: 3 })];
    const api = {
      sourceRecordDeletePreview: vi.fn(async () => previews.shift()!),
      sourceRecordDelete: vi
        .fn()
        .mockRejectedValueOnce(new Error("Error invoking remote method 'x': SourceContractError: stale-delete-preview"))
        .mockResolvedValueOnce({ id: 'job-1', recordId: 'gmail:r1', epoch: 2 }),
      onSourceDataChanged: () => () => undefined,
    };
    setBriefForTests(api);
    const onAccepted = vi.fn();
    act(() => root.render(React.createElement(SourceRecordDelete, { recordId: 'gmail:r1', onAccepted })));
    act(() => buttonNamed('Delete from Brief', host)!.click());
    await settle();
    act(() => (dialog()!.querySelector('[data-testid="source-record-delete-confirm"]') as HTMLButtonElement).click());
    await settle();
    expect(onAccepted).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain('This record changed since you opened this');
    expect(dialog()!.textContent).toContain('3 retained versions');
    act(() => (dialog()!.querySelector('[data-testid="source-record-delete-confirm"]') as HTMLButtonElement).click());
    await settle();
    expect(api.sourceRecordDelete.mock.calls).toEqual([
      [{ recordId: 'gmail:r1', token: 't1' }],
      [{ recordId: 'gmail:r1', token: 't2' }],
    ]);
    expect(onAccepted).toHaveBeenCalledWith({ id: 'job-1', recordId: 'gmail:r1', epoch: 2 });
    expect(dialog()).toBeNull();
  });

  it('says so when nothing is left to delete, and offers no confirmation', async () => {
    setBriefForTests({
      sourceRecordDeletePreview: vi.fn(async () => null),
      onSourceDataChanged: () => () => undefined,
    });
    act(() => root.render(React.createElement(SourceRecordDelete, { recordId: 'gmail:r1', onAccepted: vi.fn() })));
    act(() => buttonNamed('Delete from Brief', host)!.click());
    await settle();
    expect(dialog()!.textContent).toContain('no longer in Brief');
    expect(dialog()!.querySelector('[data-testid="source-record-delete-confirm"]')).toBeNull();
  });

  // Value: protects=a failure never shows raw IPC/Electron text; fails_when=the alert repeats the thrown message.
  it('shows fixed copy for a failed preview or acceptance, never the raw IPC message', async () => {
    const api = {
      sourceRecordDeletePreview: vi
        .fn()
        .mockRejectedValueOnce(
          new Error("Error invoking remote method 'brief:sourceRecordDeletePreview': Error: DB not open"),
        )
        .mockResolvedValue(preview()),
      sourceRecordDelete: vi
        .fn()
        .mockRejectedValue(new Error("Error invoking remote method 'brief:sourceRecordDelete': SqliteError: busy")),
      onSourceDataChanged: () => () => undefined,
    };
    setBriefForTests(api);
    act(() => root.render(React.createElement(SourceRecordDelete, { recordId: 'gmail:r1', onAccepted: vi.fn() })));
    act(() => buttonNamed('Delete from Brief', host)!.click());
    await settle();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(
      'Brief could not check what it holds for this record. Try again.',
    );
    act(() => buttonNamed('Try again', dialog()!)!.click());
    await settle();
    act(() => (dialog()!.querySelector('[data-testid="source-record-delete-confirm"]') as HTMLButtonElement).click());
    await settle();
    const alert = dialog()!.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toBe('Brief could not delete this record. Nothing was removed. Try again.');
    expect(dialog()!.textContent).not.toMatch(/invoking|SqliteError|DB not open/);
  });

  it('confirmation copy names Ask evidence apart from versions and omits files when none are held', () => {
    expect(deleteConfirmationCopy(preview({ ownedFileCount: 0, evidenceCount: 0, versionCount: 1 })).scope).toBe(
      'Brief removes all retained versions of this record (1 retained version) and the Ask source evidence that came from it.',
    );
  });
});

describe('SourceRecordPurgeStatus', () => {
  const progress = (over: Partial<RecordPurgeProgress>): RecordPurgeProgress => ({
    jobId: '7b0f7c64-1d38-4c64-8c1d-5d8c3f0f2b10',
    source: 'gmail',
    status: 'pending',
    errorCode: null,
    ...over,
  });
  it('shows a failed cleanup honestly and retries it by its job identity', async () => {
    const states = [progress({ status: 'failed', errorCode: 'file-cleanup-failed' }), progress({ status: 'complete' })];
    const api = {
      sourceRecordPurgeProgress: vi.fn(async () => states[0]),
      retrySourceRecordPurge: vi.fn(async () => {
        states.shift();
      }),
      onSourceDataChanged: () => () => undefined,
    };
    setBriefForTests(api);
    act(() => root.render(React.createElement(SourceRecordPurgeStatus, { recordId: 'gmail:r1' })));
    await settle();
    expect(host.textContent).toContain('Deleted from Brief');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('removing its files from this Mac failed');
    act(() => buttonNamed('Retry cleanup', host)!.click());
    await settle();
    expect(api.retrySourceRecordPurge).toHaveBeenCalledWith({ jobId: progress({}).jobId });
    expect(host.querySelector('[data-testid="source-record-purge-status"]')?.getAttribute('data-status')).toBe(
      'complete',
    );
    expect(buttonNamed('Retry cleanup', host)).toBeUndefined();
  });

  it('never claims completion while cleanup is pending, and names a WhatsApp or Slack helper cache truthfully', () => {
    expect(purgeProgressText(progress({}))).toContain('still in progress');
    expect(purgeProgressText(progress({}))).not.toContain('gone');
    const helper = purgeProgressText(progress({ source: 'whatsapp', errorCode: 'helper-cache-retained' }));
    expect(helper).toContain('Brief no longer shows or uses it');
    expect(helper).toContain('WhatsApp’s local cache');
    expect(helper).toContain('until you disconnect this account');
    expect(purgeProgressText(progress({ source: 'slack', errorCode: 'helper-cache-retained' }))).toContain('Slack’s');
    expect(purgeProgressText(progress({ status: 'complete' }))).toContain('gone from this Mac');
  });

  // erase-helper-cached-records: a message Brief is erasing from the helper's cache itself says so.
  it('says Brief is erasing a message from the helper cache, and keeps Disconnect for what it cannot erase', () => {
    const erasing = purgeProgressText(
      progress({ source: 'whatsapp', errorCode: 'helper-cache-retained', helperCleanup: 'erasing' }),
    );
    expect(erasing).toContain('WhatsApp’s local cache');
    expect(erasing).toContain('Brief is erasing it there');
    expect(erasing).toContain('tries again');
    expect(erasing).not.toContain('disconnect');
    expect(erasing).not.toContain('gone');
    const waiting = purgeProgressText(
      progress({ source: 'whatsapp', errorCode: 'helper-cache-retained', helperCleanup: 'waiting-for-send' }),
    );
    expect(waiting).toContain('once its send from Brief is settled');
    const profile = purgeProgressText(
      progress({ source: 'slack', errorCode: 'helper-cache-retained', helperCleanup: 'at-disconnect' }),
    );
    expect(profile).toContain('until you disconnect this account');
  });

  it('renders nothing for a record Brief never deleted', async () => {
    setBriefForTests({
      sourceRecordPurgeProgress: vi.fn(async () => null),
      onSourceDataChanged: () => () => undefined,
    });
    act(() => root.render(React.createElement(SourceRecordPurgeStatus, { recordId: 'gmail:r1' })));
    await settle();
    expect(host.textContent).toBe('');
  });
});

describe('the one shared status mapping', () => {
  it('uses the exact copy and says nothing for a current record', () => {
    expect(SOURCE_STATUS_LABELS).toEqual({
      current: null,
      'deleted-at-source': 'Deleted at source',
      'access-lost': 'Access lost',
      'deleted-from-brief': 'Deleted from Brief',
    });
    expect(sourceStatusLabel(undefined)).toBeNull();
    act(() =>
      root.render(
        React.createElement(
          'div',
          null,
          React.createElement(SourceStatusBadge, { status: 'current' }),
          React.createElement(SourceStatusNote, {
            status: {
              state: 'deleted-at-source',
              epoch: 1,
              reason: 'sender-deleted',
              sourceDeletedAt: Date.UTC(2026, 9, 1),
              observedAt: null,
            },
          }),
        ),
      ),
    );
    expect(host.querySelector('[data-testid="source-status"]')).toBeNull();
    const note = host.querySelector('[data-testid="source-status-note"]')!.textContent!;
    expect(note).toContain('Deleted at source');
    expect(note).toContain('Deleted by the sender for everyone');
  });

  // complete-uat-ws05-search-drive D5 (REV-28): a citation or detail of a Drive file no longer shared says so.
  it('detail note says Access lost', () => {
    act(() =>
      root.render(
        React.createElement(SourceStatusNote, {
          status: {
            state: 'access-lost',
            epoch: 2,
            reason: 'drive-access-lost',
            sourceDeletedAt: null,
            observedAt: null,
          },
        }),
      ),
    );
    const note = host.querySelector('[data-testid="source-status-note"]')!.textContent!;
    expect(note).toContain('Access lost');
    expect(note).toContain('No longer shared with you');
    expect(note).not.toContain('Deleted');
  });
});
