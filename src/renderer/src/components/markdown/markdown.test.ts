import { beforeEach, expect, it, vi } from 'vitest';
import type { SourceEntry } from '../../../../shared/web/types.js';
import { readableMarkdown } from '../../../../shared/web/obsidianMarkdown.js';
import { markdownPreview, savedCopyMarkdownPreview } from './markdown.js';

vi.mock('../../../../shared/web/obsidianMarkdown.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../shared/web/obsidianMarkdown.js')>();
  return { ...actual, readableMarkdown: vi.fn(actual.readableMarkdown) };
});

beforeEach(() => vi.mocked(readableMarkdown).mockClear());

function savedEntry(bodyMd: string, source: SourceEntry['source'] = 'gmail'): SourceEntry {
  return {
    contentId: `${source}:one`,
    source,
    context: 'work',
    timestamp: null,
    title: 'Saved source',
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [],
    metadataLines: [],
    topics: [],
    bodyMd,
  };
}

it('reuses one saved-copy parse across excerpt lengths and reparses changed or new entries', () => {
  const body =
    '# Heading\n\n**words** [label](https://remote.test) ![photo](https://remote.test/image)\n\n' +
    '<script>alert(1)</script>\n\n[[Project Plan|plan]] ' +
    'more '.repeat(60);
  const expectedRail = markdownPreview(body, 110);
  const expectedCard = markdownPreview(body, 180);
  vi.mocked(readableMarkdown).mockClear();

  const entry = savedEntry(body);
  expect(savedCopyMarkdownPreview(entry, 110)).toBe(expectedRail);
  expect(savedCopyMarkdownPreview(entry, 180)).toBe(expectedCard);
  expect(savedCopyMarkdownPreview(entry, 110)).toBe(expectedRail);
  expect(readableMarkdown).toHaveBeenCalledTimes(1);
  expect(expectedCard).toContain('Heading words label plan');
  expect(expectedCard).not.toMatch(/remote\.test|photo|<script>|alert\(1\)/);

  entry.bodyMd = '**Changed** [link](https://remote.test)';
  expect(savedCopyMarkdownPreview(entry, 180)).toBe('Changed link');
  expect(readableMarkdown).toHaveBeenCalledTimes(2);
  expect(savedCopyMarkdownPreview({ ...entry }, 110)).toBe('Changed link');
  expect(readableMarkdown).toHaveBeenCalledTimes(3);
});

it('strips highlight marks only from an Obsidian preview', () => {
  expect(markdownPreview('see you ==soon==')).toBe('see you ==soon==');
  expect(savedCopyMarkdownPreview(savedEntry('see you ==soon=='))).toBe('see you ==soon==');
  expect(savedCopyMarkdownPreview(savedEntry('see you ==soon==', 'obsidian'))).toBe('see you soon');
});
