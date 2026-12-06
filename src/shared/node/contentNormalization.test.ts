import { it, expect } from 'vitest';
import { normalizeContent } from './contentNormalization';
import type { ContentBodyStatus } from '../web/types';
const BODY_STATES: ContentBodyStatus[] = ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'];
it('preserves explicit states and reconciles empty/stripped ok bodies', () => {
  for (const bodyStatus of BODY_STATES)
    expect(normalizeContent({ body: '', bodyFormat: 'text', bodyStatus, title: null }).bodyStatus).toBe(
      bodyStatus === 'ok' ? 'source-empty' : bodyStatus,
    );
  expect(
    normalizeContent({ body: '<script>evil()</script>', bodyFormat: 'html', bodyStatus: 'ok', title: null }).bodyStatus,
  ).toBe('partial');
});
it('sanitizes and chooses useful previews or body with empty fallback', () => {
  const base = {
    body: '<p>Readable text</p><script>evil()</script>',
    bodyFormat: 'html' as const,
    bodyStatus: 'ok' as const,
    title: 'Title',
  };
  expect(normalizeContent(base)).toMatchObject({ body: 'Readable text', preview: 'Readable text', bodyStatus: 'ok' });
  expect(normalizeContent({ ...base, preview: 'Useful snippet' }).preview).toBe('Useful snippet');
  expect(normalizeContent({ ...base, preview: 'Title' }).preview).toBe('Readable text');
  expect(normalizeContent({ ...base, body: '', preview: 'Title' }).preview).toBe('Title');
});
