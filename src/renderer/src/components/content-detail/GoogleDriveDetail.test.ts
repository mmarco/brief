// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { GoogleDriveDetail } from '../../../../shared/web/sourceInspection';
import type { DrivePreview } from '../../../../shared/web/googleDrivePreview';
import { GoogleDriveDetailView } from './GoogleDriveDetail';
import { setBriefForTests } from '../../lib/brief.js';
import { ReaderSourceLinkContext } from '../inbox/readerMailHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const detail = (id: string): GoogleDriveDetail => ({
  id,
  source: 'google-drive',
  accountId: 'a',
  accountLabel: 'Account',
  title: 'Plan',
  preview: '',
  timestamp: Date.UTC(2026, 8, 29),
  context: 'ambiguous',
  bodyMd: null,
  bodyStatus: 'not-downloaded',
  bodyFormat: 'text',
  enabled: true,
  fields: [],
  fileId: 'f',
  mimeType: 'application/vnd.google-apps.presentation',
  description: 'Team plan',
  ownerNames: ['Owner'],
  ownerEmails: [],
  parentNames: [],
  createdAt: null,
  modifiedAt: null,
  size: null,
  webViewLink: 'https://drive.google.com/open?id=f',
  providerRevision: '1',
});
let root: Root | undefined, container: HTMLDivElement;
const mount = async (id: string) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(React.createElement(GoogleDriveDetailView, { detail: detail(id) })));
};
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  container?.remove();
});

it('labels a transient first-slide image, opens the original and releases the grant on close', async () => {
  const release = vi.fn(async () => undefined),
    open = vi.fn(async () => true);
  setBriefForTests({
    drivePreview: async () => ({
      kind: 'image',
      grantId: 'g',
      url: `brief-drive-preview://image/${'a'.repeat(64)}`,
      label: 'First slide preview · may not show the full deck',
    }),
    releaseDrivePreview: release,
    openDriveFile: open,
  });
  await mount('one');
  expect(container.querySelector('img')?.getAttribute('src')).toContain('brief-drive-preview://image/');
  expect(container.textContent).toContain('may not show the full deck');
  await act(async () => {
    container.querySelector('button')!.click();
  });
  expect(open).toHaveBeenCalledWith('one');
  act(() => root!.unmount());
  root = undefined;
  expect(release).toHaveBeenCalledWith('g');
});

it('shows provider unavailability and fetch failure with a browser fallback', async () => {
  setBriefForTests({
    drivePreview: async () => ({ kind: 'unavailable', reason: 'No preview is available for this file' }),
    releaseDrivePreview: async () => undefined,
    openDriveFile: async () => false,
  });
  await mount('one');
  expect(container.textContent).toContain('No preview is available for this file. Open the file in Google Drive');
  await act(async () => {
    container.querySelector('button')!.click();
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not open');
  act(() => root!.unmount());
  root = undefined;
  container.remove();
  setBriefForTests({
    drivePreview: async () => {
      throw new Error('offline');
    },
    releaseDrivePreview: async () => undefined,
    openDriveFile: async () => false,
  });
  await mount('two');
  expect(container.textContent).toContain('Preview could not be loaded');
});

it('keeps file metadata above a named temporary Preview region when preview is unavailable', async () => {
  setBriefForTests({
    drivePreview: async () => ({ kind: 'unavailable', reason: 'Account grant missing' }),
    releaseDrivePreview: async () => undefined,
    openDriveFile: async () => true,
  });
  await mount('one');
  const metadata = container.querySelector('.drive-detail__metadata')!;
  expect(metadata.textContent).toContain('Owner');
  expect(metadata.textContent).toContain('Not reported');
  expect(metadata.textContent).toContain('Size');
  const region = container.querySelector('[aria-label="Drive preview"]')!;
  expect(region.querySelector('h3')?.textContent).toBe('Preview');
  expect(region.textContent).toContain('Account grant missing');
  expect(region.textContent).toContain('on demand');
  expect(container.textContent).toContain('document stays in Google Drive');
  expect(container.textContent).not.toContain('Download');
});

it('never shows a late preview under another filename and releases the old grant', async () => {
  let resolveOld!: (value: DrivePreview) => void;
  let resolveNew!: (value: DrivePreview) => void;
  const oldPreview = new Promise<DrivePreview>((resolve) => {
    resolveOld = resolve;
  });
  const newPreview = new Promise<DrivePreview>((resolve) => {
    resolveNew = resolve;
  });
  const release = vi.fn(async () => undefined);
  setBriefForTests({
    drivePreview: (id: string) => (id === 'old' ? oldPreview : newPreview),
    releaseDrivePreview: release,
    openDriveFile: async () => true,
  });
  await mount('old');
  await act(async () =>
    root!.render(React.createElement(GoogleDriveDetailView, { detail: { ...detail('new'), title: 'New filename' } })),
  );
  await act(async () =>
    resolveOld({
      kind: 'image',
      grantId: 'old-grant',
      url: `brief-drive-preview://image/${'b'.repeat(64)}`,
      label: 'Old thumbnail',
    }),
  );
  expect(release).toHaveBeenCalledWith('old-grant');
  expect(container.textContent).toContain('New filename');
  expect(container.textContent).not.toContain('Old thumbnail');
  expect(container.textContent).toContain('Loading preview');
  await act(async () => resolveNew({ kind: 'unavailable', reason: 'Network unavailable' }));
  expect(container.textContent).toContain('Network unavailable');
});

// Value: protects=in the shared frame "Open in Google Drive" is the frame's link, opens the file by its ID and keeps
// its failure text in the body (unify-inbox-reader-headers D1); fails_when=the link shows twice or the failure is
// lost; why_new=Drive drew a private button below its preview.
it('draws Open in Google Drive in the frame slot, with its failure in the body', async () => {
  const openDriveFile = vi.fn(async () => false);
  setBriefForTests({
    drivePreview: async () => ({ kind: 'unavailable', reason: 'No preview' }) as DrivePreview,
    releaseDrivePreview: async () => undefined,
    openDriveFile,
  });
  const slot = document.createElement('span');
  document.body.append(slot);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        ReaderSourceLinkContext.Provider,
        { value: slot },
        React.createElement(GoogleDriveDetailView, { detail: detail('file-a') }),
      ),
    ),
  );
  const link = slot.querySelector<HTMLButtonElement>('button.reader-source-link')!;
  expect(link.textContent).toBe('Open in Google Drive');
  expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Open in Google Drive')).toBe(false);
  await act(async () => link.click());
  expect(openDriveFile.mock.calls).toEqual([['file-a']]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Could not open this file in the browser.');
  slot.remove();
});
