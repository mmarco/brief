import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import type { Root, RootContent } from 'mdast';
import { describe, expect, it } from 'vitest';
import {
  compileExclusions,
  extractInlineFields,
  extractInlineTags,
  extractWikiLinks,
  obsidianContentText,
  obsidianLinkKey,
  obsidianNoteKey,
  readableMarkdown,
  remarkObsidianCallouts,
  remarkObsidianHighlights,
  remarkPluginsFor,
  remarkSourceLineBreaks,
  splitFrontmatter,
  storedWikiLinks,
  stripObsidianComments,
  tagsInText,
} from './obsidianMarkdown';

describe('wikilinks and embeds', () => {
  it('parses every link form with target, subpath, display and embed', () => {
    expect(
      extractWikiLinks(
        '[[Plan]] [[Project Plan#Risks|the risks]] [[Note#^abc123]] ![[diagram.png]] ![[clip.webm|640x480]] ![[Spec#Scope|scope]]',
      ),
    ).toEqual([
      { target: 'Plan', subpath: null, display: null, embed: false },
      { target: 'Project Plan', subpath: 'Risks', display: 'the risks', embed: false },
      { target: 'Note', subpath: '^abc123', display: null, embed: false },
      { target: 'diagram.png', subpath: null, display: null, embed: true },
      { target: 'clip.webm', subpath: null, display: null, embed: true },
      { target: 'Spec', subpath: 'Scope', display: 'scope', embed: true },
    ]);
  });
  it("keeps folder-qualified targets, tables' escaped dividers, and drops self-links from storage", () => {
    const links = extractWikiLinks(
      '[[Projects/Plan.md]] [[#Heading]]\n\n| a | [[Budget\\|budget]] |\n| --- | --- |\n| 1 | 2 |',
    );
    expect(links.map((l) => l.target)).toEqual(['Projects/Plan.md', '', 'Budget']);
    expect(links[2]?.display).toBe('budget');
    expect(storedWikiLinks(links).map((l) => l.target)).toEqual(['Projects/Plan.md', 'Budget']);
  });
  it('never reads a link inside inline or fenced code', () => {
    expect(
      extractWikiLinks(
        '`[[inline]]`\n\n```\n[[fenced]]\n![[fenced.png]]\n```\n\n~~~\n[[tilde]]\n~~~\n\n    [[indented]]\n\n[[real]]',
      ).map((l) => l.target),
    ).toEqual(['real']);
  });
  it('ignores empty and unclosed brackets without throwing', () => {
    expect(extractWikiLinks('[[]] [[|x]] [[unclosed and [[a]b]]')).toEqual([]);
  });
  it('keys names the way links match them', () => {
    expect(obsidianNoteKey('Café.MD')).toBe('café');
    expect(obsidianNoteKey('Café.md')).toBe('café');
    expect(obsidianLinkKey('Projects/Plan.md')).toBe('plan');
    expect(obsidianLinkKey('Budget')).toBe('budget');
    expect(obsidianLinkKey('_attachments/Diagram.PNG')).toBe('diagram.png');
  });
});

describe('frontmatter and comments', () => {
  it('splits a leading properties block only', () => {
    expect(splitFrontmatter('---\ndate: 2024-03-12\ntags: [a]\n---\nBody\n---\nnot yaml')).toEqual({
      yaml: 'date: 2024-03-12\ntags: [a]\n',
      body: 'Body\n---\nnot yaml',
    });
    expect(splitFrontmatter('﻿---\r\na: 1\r\n---\r\nBody')).toEqual({ yaml: 'a: 1\r\n', body: 'Body' });
    expect(splitFrontmatter('---\n---\nBody')).toEqual({ yaml: '', body: 'Body' });
    expect(splitFrontmatter('Intro\n---\na: 1\n---')).toEqual({ yaml: null, body: 'Intro\n---\na: 1\n---' });
    expect(splitFrontmatter('---\nnever closed')).toEqual({ yaml: null, body: '---\nnever closed' });
  });
  it('removes inline and multi-line comments outside code, and an unclosed comment to the end', () => {
    expect(stripObsidianComments('Keep %%private reminder%% this')).toBe('Keep  this');
    expect(stripObsidianComments('A\n%%\nline one\n\nline two\n%%\nB')).toBe('A\nB');
    expect(stripObsidianComments('Start %%hidden\nstill hidden%% end')).toBe('Start \n end');
    expect(stripObsidianComments('Before\n%% open forever\nlost')).toBe('Before');
  });
  it('leaves comment markers inside code as text', () => {
    const fenced = 'Text\n```\n%% not a comment %%\n```\nAfter %%gone%%';
    expect(stripObsidianComments(fenced)).toBe('Text\n```\n%% not a comment %%\n```\nAfter ');
    expect(stripObsidianComments('Use `%%` to comment %%hidden%%')).toBe('Use `%%` to comment ');
    expect(stripObsidianComments('50% off, no comment')).toBe('50% off, no comment');
  });
  it('gives Content the body without properties or comments, and never changes its input', () => {
    const raw = '---\ndate: 2024-03-12\n---\n# Title\n\n%%private%%Visible';
    expect(obsidianContentText(raw)).toBe('# Title\n\nVisible');
    expect(raw).toContain('%%private%%');
  });
});

describe('tags', () => {
  it("finds inline tags with Obsidian's edges", () => {
    expect(tagsInText('#project and #area/work, #123 no, #2024-plan yes, a#b no, #über ok, #a/b/ trailing')).toEqual([
      'project',
      'area/work',
      '2024-plan',
      'über',
      'a/b',
    ]);
    expect(tagsInText('# heading marker #')).toEqual([]);
  });
  it('skips tags inside code, links, wikilinks and URLs', () => {
    expect(
      extractInlineTags(
        '# Heading #real\n\n`#code` [#linktext](https://x.test/#frag) [[Note#heading]] https://x.test/#auto\n\n```\n#fenced\n```\n- item #listed',
      ),
    ).toEqual(['real', 'listed']);
  });
});

describe('Dataview inline fields', () => {
  it('reads the three forms in document order, several per line', () => {
    const text =
      'date:: 2024-03-12\nMet the team [day:: 2023-06-01] in Boston (mood:: good) and [rating:: 9]\n- **Due**:: 2024-04-01\n- [ ] task [prio:: high]';
    expect(extractInlineFields(text)).toEqual([
      { key: 'date', value: '2024-03-12' },
      { key: 'day', value: '2023-06-01' },
      { key: 'mood', value: 'good' },
      { key: 'rating', value: '9' },
      { key: 'Due', value: '2024-04-01' },
      { key: 'prio', value: 'high' },
    ]);
  });
  it('keeps escaped and nested brackets in a value', () => {
    expect(extractInlineFields('[note:: a \\] b] [link:: [[Budget]]]')).toEqual([
      { key: 'note', value: 'a ] b' },
      { key: 'link', value: '[[Budget]]' },
    ]);
  });
  it('ignores fields inside code and lines without a key', () => {
    expect(
      extractInlineFields('```\ndate:: 2020-01-01\n```\n`day:: 2020-01-02` text\nhttp://x.test::y\n[not a field]'),
    ).toEqual([]);
  });
  it('skips over-long lines like Dataview', () => {
    expect(extractInlineFields(`date:: 2024-01-01 ${'x'.repeat(40_000)}`)).toEqual([]);
  });
});

describe('bounded time on pathological input', () => {
  const big = (unit: string): string => unit.repeat(Math.ceil((256 * 1024) / unit.length));
  it.each([
    ['brackets', '['],
    ['parens', '(k:: '],
    ['fields', '[a:: '],
    ['wikis', '[['],
    ['open links', '[[a '],
    ['open embeds', '![[a|'],
    ['comments', '%%`'],
    ['hashes', '#'],
    ['slashed tags', ' #a' + '/'.repeat(5000) + 'b'],
    ['backticks', '`'],
    ['colons', 'a::'],
    ['fences', '```\n'],
    ['frontmatter', '---\n'],
  ])(
    '%s',
    (_name, unit) => {
      const text = big(unit);
      const start = performance.now();
      obsidianContentText(text);
      extractInlineFields(
        text
          .split('\n')
          .map((l) => l.slice(0, 30_000))
          .join('\n'),
      );
      extractWikiLinks(text);
      extractInlineTags(text);
      expect(performance.now() - start).toBeLessThan(10_000);
    },
    20_000,
  );
});

describe('Excluded files, as Obsidian 1.13.7 matches them', () => {
  const match = (filters: string[], paths: string[]): string[] => {
    const e = compileExclusions(filters);
    return paths.filter((p) => e.test(p));
  };
  it('treats a plain entry as a case-insensitive prefix with no folder boundary', () => {
    expect(match(['Arch'], ['Archive/old.md', 'archive/x.md', 'Arch.md', 'Projects/Archive.md', 'March.md'])).toEqual([
      'Archive/old.md',
      'archive/x.md',
      'Arch.md',
    ]);
    expect(match(['templates/'], ['Templates/Daily.md', 'Templates.md'])).toEqual(['Templates/Daily.md']);
    expect(match(['Notes/a.md'], ['Notes/a.md', 'Notes/a.md.bak', 'notes/A.MD'])).toEqual([
      'Notes/a.md',
      'Notes/a.md.bak',
      'notes/A.MD',
    ]);
  });
  it('escapes regular-expression characters in a plain entry', () => {
    expect(match(['a.b (c)|d-e+'], ['a.b (c)|d-e+/x.md', 'aXb (c)|d-e+/x.md'])).toEqual(['a.b (c)|d-e+/x.md']);
    expect(match(['[draft]'], ['[Draft] plan.md', 'd.md'])).toEqual(['[Draft] plan.md']);
  });
  it('runs a /pattern/ entry case-insensitively anywhere in the path; two characters is not a pattern', () => {
    expect(match(['/\\.excalidraw\\.md$/'], ['Drawing.EXCALIDRAW.md', 'Drawing.md'])).toEqual([
      'Drawing.EXCALIDRAW.md',
    ]);
    expect(match(['/secret/'], ['a/Secret stuff.md', 'b.md'])).toEqual(['a/Secret stuff.md']);
    // Two characters is not a pattern: `//` is a plain prefix, as in Obsidian.
    expect(match(['//'], ['//x', 'a.md'])).toEqual(['//x']);
  });
  it('trims entries, skips empty ones, and skips an invalid pattern while the others apply', () => {
    const e = compileExclusions(['  Drafts  ', '   ', '', '/[unclosed/']);
    expect(e.invalid).toEqual(['/[unclosed/']);
    expect(['Drafts/a.md', 'drafts2.md', 'b.md'].filter((p) => e.test(p))).toEqual(['Drafts/a.md', 'drafts2.md']);
  });
});

describe('source line breaks, callouts and highlights', () => {
  /** Render a body the way a reader does, with skipHtml, and return the HTML. */
  function render(text: string, dialect?: Parameters<typeof remarkPluginsFor>[0]): string {
    return renderToStaticMarkup(
      createElement(ReactMarkdown, { remarkPlugins: remarkPluginsFor(dialect), skipHtml: true }, text),
    );
  }
  const count = (html: string, part: string): number => html.split(part).length - 1;

  it('shows each newline of a literal body as a line break, inside its paragraph', () => {
    expect(render('one\ntwo\nthree\n\nfour', 'literal')).toBe('<p>one<br/>\ntwo<br/>\nthree</p>\n<p>four</p>');
  });

  it('keeps soft line breaks without a dialect, as today', () => {
    expect(render('one\ntwo')).toBe('<p>one\ntwo</p>');
    expect(render('one\ntwo', undefined)).toBe('<p>one\ntwo</p>');
  });

  it('renders an Obsidian callout with its type, title and text, and a highlight', () => {
    const html = render('> [!warning] Deadline\n> Freeze is ==Friday==', 'obsidian');
    expect(html).toBe(
      '<div class="markdown-callout" data-callout="warning">\n' +
        '<p class="markdown-callout__type">Warning</p>\n' +
        '<p class="markdown-callout__title">Deadline</p>\n' +
        '<p>Freeze is <mark class="markdown-highlight">Friday</mark></p>\n' +
        '</div>',
    );
    expect(html).not.toContain('[!warning]');
    expect(html).not.toContain('==');
  });

  it('shows a callout without a title as the type and the text only', () => {
    expect(render('> [!note]\n> body', 'obsidian')).toBe(
      '<div class="markdown-callout" data-callout="note">\n<p class="markdown-callout__type">Note</p>\n<p>body</p>\n</div>',
    );
  });

  it('ignores a fold sign after the type and keeps a title with inline marks', () => {
    expect(render('> [!TIP]- **Bold** title\n> text', 'obsidian')).toBe(
      '<div class="markdown-callout" data-callout="tip">\n' +
        '<p class="markdown-callout__type">Tip</p>\n' +
        '<p class="markdown-callout__title"><strong>Bold</strong> title</p>\n' +
        '<p>text</p>\n' +
        '</div>',
    );
  });

  it('leaves callout and highlight syntax inside code as typed', () => {
    expect(render('```\n> [!note] T\n==x==\n```', 'obsidian')).toBe('<pre><code>&gt; [!note] T\n==x==\n</code></pre>');
    expect(render('See `> [!note]` and `==x==` here', 'obsidian')).toBe(
      '<p>See <code>&gt; [!note]</code> and <code>==x==</code> here</p>',
    );
  });

  it('reads callouts and highlights as text in the markdown dialect', () => {
    expect(render('==x==\n\n> [!note] T', 'markdown')).toBe(
      '<p>==x==</p>\n<blockquote>\n<p>[!note] T</p>\n</blockquote>',
    );
  });

  it('does not add a line break inside fenced code', () => {
    const html = render('before\n\n```\na\nb\n```', 'literal');
    expect(html).toBe('<p>before</p>\n<pre><code>a\nb\n</code></pre>');
    expect(count(html, '<br/>')).toBe(0);
  });

  it('highlights only flanked pairs and leaves an unclosed mark as typed', () => {
    expect(render('a == b and ==open only, then ==**bold** part==', 'obsidian')).toBe(
      '<p>a == b and ==open only, then <mark class="markdown-highlight"><strong>bold</strong> part</mark></p>',
    );
  });

  it('keeps the no-dialect plugin list as the shared one', () => {
    expect(remarkPluginsFor()).toBe(remarkPluginsFor(undefined));
    expect(remarkPluginsFor('obsidian')).toBe(remarkPluginsFor('obsidian'));
  });

  it('reads a callout and a highlight as prose in previews', () => {
    const text = readableMarkdown('> [!warning] Deadline\n> Freeze is ==Friday==', { obsidian: true });
    expect(text).toContain('Deadline');
    expect(text).toContain('Freeze is Friday');
    expect(text).not.toContain('[!warning]');
    expect(text).not.toContain('==');
  });

  it('keeps highlight and callout marks as typed in a preview of other text', () => {
    expect(readableMarkdown('a ==soon== b')).toBe('a ==soon== b');
    expect(readableMarkdown('a ==soon== b', { obsidian: true })).toBe('a soon b');
    expect(readableMarkdown('> [!note] Title\n> Body')).toBe('[!note] Title Body');
    expect(readableMarkdown('> [!note] Title\n> Body', { obsidian: true })).toBe('Title Body');
  });

  it('runs the three plugins over a 4,000,000-character text node in linear time', () => {
    // The tree is built directly: remark's own parse of one long paragraph is
    // not what this test measures.
    const text = '[!note] ' + '==a \n'.repeat(400_000) + '='.repeat(1_000_000) + ' ==b=='.repeat(166_667);
    expect(text.length).toBeGreaterThan(4_000_000);
    const tree: Root = {
      type: 'root',
      children: [{ type: 'blockquote', children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }] }],
    };
    const started = performance.now();
    for (const plugin of [remarkObsidianCallouts, remarkObsidianHighlights, remarkSourceLineBreaks]) plugin()(tree);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(tree.children[0]?.data).toMatchObject({ hName: 'div' });
  });

  it('keeps an escaped highlight sign as typed', () => {
    expect(render('\\==x==', 'obsidian')).toBe('<p>==x==</p>');
    expect(render('a \\===x== b', 'obsidian')).toBe('<p>a =<mark class="markdown-highlight">x</mark> b</p>');
    expect(render('> [!note] T\n> \\==x==', 'obsidian')).not.toContain('<mark');
    expect(readableMarkdown('\\==x==', { obsidian: true })).toBe('==x==');
  });

  it('reads a run of three signs from the left (a known limit)', () => {
    expect(render('===x===', 'obsidian')).toBe('<p><mark class="markdown-highlight">=x</mark>=</p>');
  });

  it('highlights across a line break inside one paragraph', () => {
    expect(render('==a\nb==', 'obsidian')).toBe('<p><mark class="markdown-highlight">a<br/>\nb</mark></p>');
  });

  it('renders a nested callout and a callout inside a list', () => {
    const nested = render('> [!note] Outer\n> > [!tip] Inner\n> > body', 'obsidian');
    expect(count(nested, 'class="markdown-callout"')).toBe(2);
    expect(nested).toMatch(/data-callout="note">.*<div class="markdown-callout" data-callout="tip">/s);
    expect(nested).not.toContain('[!');
    const listed = render('- > [!warning] In list\n  > text', 'obsidian');
    expect(listed).toMatch(/<li>\s*<div class="markdown-callout" data-callout="warning">/);
    expect(listed).toContain('<p class="markdown-callout__title">In list</p>');
  });

  it('keeps 600,000 pending or trailing nodes without a stack overflow', () => {
    const many = (): RootContent[] =>
      Array.from(
        { length: 600_000 },
        () => ({ type: 'emphasis', children: [{ type: 'text', value: 'x' }] }) as RootContent,
      );
    const inline: Root = {
      type: 'root',
      children: [{ type: 'paragraph', children: [{ type: 'text', value: '==a ' }, ...many()] as never }],
    };
    expect(() => remarkObsidianHighlights()(inline)).not.toThrow();
    const paragraph = inline.children[0] as { children: RootContent[] };
    expect(paragraph.children).toHaveLength(600_002);
    const blocks: Root = {
      type: 'root',
      children: [
        {
          type: 'blockquote',
          children: [
            { type: 'paragraph', children: [{ type: 'text', value: '[!note] T' }] },
            ...Array.from({ length: 600_000 }, () => ({ type: 'thematicBreak' }) as const),
          ],
        },
      ],
    };
    expect(() => remarkObsidianCallouts()(blocks)).not.toThrow();
  });
});
