import { describe, expect, it } from 'vitest';
import { projectRichChat, replaceRichText } from './richChatProjection';

describe('rich chat draft projection', () => {
  it('styles valid native markers and maps visible edits into raw text', () => {
    const draft = projectRichChat('See *tonight* soon', 'whatsapp');
    expect(draft.visible).toBe('See tonight soon');
    expect(draft.runs.map(({ text, mark }) => [text, mark])).toEqual([
      ['See ', null],
      ['tonight', 'bold'],
      [' soon', null],
    ]);
    expect(draft.rawOffset(4)).toBe(5);
    expect(draft.rawOffset(11, 'end')).toBe(12);
  });

  it('leaves literal punctuation and unsupported marks visible', () => {
    expect(projectRichChat('2 * 3 * 4 and snake_case', 'whatsapp').visible).toBe('2 * 3 * 4 and snake_case');
    expect(projectRichChat('`not code`', 'whatsapp').visible).toBe('`not code`');
  });

  it('projects every supported style without changing the stored source', () => {
    const raw = '*bold* _italic_ ~strike~ `code` ```block```\n> quote\nhttps://example.com';
    const draft = projectRichChat(raw, 'slack');
    expect(draft.runs.map((run) => run.mark)).toEqual([
      'bold',
      null,
      'italic',
      null,
      'strike',
      null,
      'code',
      null,
      'block',
      null,
      'quote',
      null,
      'link',
    ]);
    expect(draft.raw).toBe(raw);
  });

  it('keeps a multi-line code block styled across its line break', () => {
    const draft = projectRichChat('Before ```first\nsecond``` after', 'slack');
    expect(draft.visible).toBe('Before first\nsecond after');
    expect(draft.runs.map((run) => [run.text, run.mark])).toEqual([
      ['Before ', null],
      ['first\nsecond', 'block'],
      [' after', null],
    ]);
  });
});

it.each(['slack', 'whatsapp'] as const)('keeps %s toolbar formatting inside words and exits on space', (dialect) => {
  const middle = projectRichChat('pre*fix*es', dialect);
  expect(middle.visible).toBe('prefixes');
  expect(middle.runs[1]?.mark).toBe('bold');
  const draft = projectRichChat('*Hello*', dialect);
  expect(replaceRichText(draft, 5, 5, ' ')?.value).toBe('*Hello* ');
});

it('shows Slack link labels and edits the whole native link at its boundaries', () => {
  const value = 'See [the guide](https://example.com/a?x=1&y=2)';
  const draft = projectRichChat(value, 'slack');
  expect(draft.visible).toBe('See the guide');
  expect(draft.runs.at(-1)).toMatchObject({ mark: 'link', href: 'https://example.com/a?x=1&y=2' });
  expect(replaceRichText(draft, 4, 13, '')?.value).toBe('See ');
  expect(replaceRichText(draft, 13, 13, '!')?.value).toBe(value + '!');
  expect(replaceRichText(draft, 4, 13, 'docs')?.value).toBe('See [docs](https://example.com/a?x=1&y=2)');
  expect(projectRichChat('[unsafe](javascript:alert)', 'slack').runs[0]?.mark).toBeNull();
});

it('blocks edits spanning distinct link targets even when both runs have the same style', () => {
  const draft = projectRichChat('[One](https://one.test)[Two](https://two.test)', 'slack');
  expect(replaceRichText(draft, 1, 5, 'other')).toBeNull();
  expect(replaceRichText(draft, 0, 6, '')).toBeNull();
});
