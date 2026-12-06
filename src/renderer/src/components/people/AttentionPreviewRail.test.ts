// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AttentionPreview, AttentionPreviewItem } from '../../../../shared/web/attention';
import { AttentionPreviewRail } from './AttentionPreviewRail';

const { api } = vi.hoisted(() => ({ api: { attentionPreview: vi.fn() } }));
vi.mock('../../lib/brief.js', () => ({ brief: () => api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const item = (id: string, bucket: AttentionPreviewItem['bucket']): AttentionPreviewItem => ({
  id,
  source: 'gmail',
  accountId: 'mail',
  senderName: 'Anna Lindqvist',
  snippet: 'Budget review',
  at: 1_700_000_000_000,
  bucket,
});
const preview = (bucket: AttentionPreviewItem['bucket']): AttentionPreview => ({
  windowStart: 0,
  counts: { attention: bucket === 'attention' ? 1 : 0, 'caught-up': bucket === 'caught-up' ? 1 : 0, muted: 0 },
  buckets: [['m1', bucket]],
  capped: false,
  items: [item('m1', bucket)],
  nextCursor: null,
});
async function show(version: number): Promise<void> {
  await act(async () =>
    root.render(React.createElement(AttentionPreviewRail, { version, marks: true, onMoved: () => undefined })),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

// Value: protects=inbox-attention "One name on all surfaces": the Attention rules preview names the second section For
// your information on its tile, its row tag and its "Was" mark, and never the old name; fails_when=any of the three
// still says Caught up; why_new=add-inbox-priorities 6.1 (the rail had no unit test)
it('names the second section For your information on the tile, the row tag and the Was mark', async () => {
  api.attentionPreview.mockResolvedValue(preview('caught-up'));
  await show(0);
  expect([...host.querySelectorAll('[data-preview-tile] dt')].map((dt) => dt.textContent)).toEqual([
    'Attention',
    'For your information',
    'Muted',
  ]);
  expect(host.querySelector('[data-preview-row="m1"] .brief-preview__tag')?.textContent).toBe('For your information');
  api.attentionPreview.mockResolvedValue(preview('attention'));
  await show(1);
  expect(host.querySelector('[data-preview-row="m1"] .brief-preview__was')?.textContent).toBe(
    'Was For your information',
  );
  expect(host.textContent).not.toMatch(/caught up/i);
});
