// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  MarkdownViewer,
  renderMarkdownDocument,
  useMarkdownDocument,
  type MarkdownDocument,
  type WikilinkTargets,
} from './MarkdownViewer.js';
import type { BodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { markdownPreview, readableMarkdown } from './markdown.js';
import { TOAST_EVENT } from '../../lib/openInSource.js';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const openExternal = vi.fn(async (_uri: string) => undefined);
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({ openExternal });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
});
function show(text: string) {
  act(() => root.render(React.createElement(MarkdownViewer, { text })));
}

it('renders CommonMark and GFM semantic structure with literal code and disabled tasks', () => {
  show(
    '# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n\n**bold** *emphasis* ~~gone~~ `code`\n\n> quoted\n\n1. first\n   - nested\n\n- [x] done\n- [ ] pending\n\n| Name | State |\n| --- | --- |\n| Anna | ready |\n\n---\n\n```js\n  <script>literal</script>\n```',
  );
  for (let n = 1; n <= 6; n++) expect(container.querySelector(`h${n}`)).toBeTruthy();
  for (const selector of ['strong', 'em', 'del', 'blockquote', 'ol ul', 'table th', 'table td', 'hr'])
    expect(container.querySelector(selector)).toBeTruthy();
  expect(container.querySelector('pre code')?.textContent).toBe('  <script>literal</script>\n');
  expect(container.querySelector('pre')?.tabIndex).toBe(0);
  expect(container.querySelector('.markdown-table')?.getAttribute('tabindex')).toBe('0');
  const tasks = [...container.querySelectorAll<HTMLInputElement>('input')];
  expect(tasks.map((input) => input.disabled)).toEqual([true, true]);
  expect(tasks.map((input) => input.checked)).toEqual([true, false]);
});
it('keeps soft breaks in a paragraph, explicit hard breaks, plain and incomplete Markdown', () => {
  show('soft\nbreak  \nhard\n\n*unfinished [link](\n\n```\n  unfinished');
  expect(container.querySelectorAll('br')).toHaveLength(1);
  expect(container.textContent).toContain('soft\nbreak');
  expect(container.textContent).toContain('*unfinished [link](');
  expect(container.querySelector('pre')?.textContent).toContain('  unfinished');
  show('just plain text');
  expect(container.querySelector('p')?.textContent).toBe('just plain text');
});
it('has no executable or remote resource nodes and only explicit web link controls', async () => {
  show(
    '<script>alert(1)</script>\n\n<iframe src="https://remote.test"></iframe>\n\n![remote](https://remote.test/image)\n\n[safe](https://example.com) https://example.org [route](/ask/a/sources/b) [fragment](#b) [file](file:///tmp/a) [bad](javascript:alert(1)) [http](http://example.com) [mail](mailto:a@example.com)',
  );
  expect(container.querySelector('script,iframe,img,video,audio,object,embed,a')).toBeNull();
  expect(openExternal).not.toHaveBeenCalled();
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
  expect(buttons.map((button) => button.textContent)).toEqual(['safe', 'https://example.org', 'http']);
  expect(container.textContent).toContain('route');
  buttons[0]!.focus();
  expect(document.activeElement).toBe(buttons[0]);
  await act(async () => buttons[0]!.click());
  expect(openExternal).toHaveBeenCalledWith('https://example.com');
  openExternal.mockRejectedValueOnce(Error('refused'));
  const toast = vi.fn();
  window.addEventListener(TOAST_EVENT, toast);
  await act(async () => buttons[1]!.click());
  expect(toast.mock.calls[0]?.[0].detail.message).toBe('Could not open https://example.org');
  window.removeEventListener(TOAST_EVENT, toast);
});
it.each(['slack', 'markdown', 'literal', 'whatsapp', 'obsidian'] as const)(
  'shows HTTP destinations in %s bodies and offers HTTPS only on request',
  async (dialect) => {
    const url = 'http://www.google.com/search?q=test&lang=en';
    const labeled = dialect === 'slack' || dialect === 'markdown';
    const text = labeled ? 'Check [Google](' + url + ')' : 'Check ' + url;
    act(() => root.render(React.createElement(MarkdownViewer, { text, dialect })));
    const trigger = container.querySelector<HTMLButtonElement>('button.markdown-link');
    expect(trigger?.textContent).toBe(labeled ? 'Google' : url);
    expect(trigger?.title).toBe(url);
    await act(async () => trigger!.click());
    const dialog = document.querySelector('[role=dialog]');
    expect(dialog?.textContent).toContain(url);
    expect(openExternal).not.toHaveBeenCalled();
    await act(async () =>
      Array.from(dialog!.querySelectorAll('button'))
        .find((b) => b.textContent === 'Open HTTPS version')!
        .click(),
    );
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith('https://www.google.com/search?q=test&lang=en');
  },
);
it('keeps unsupported and credential-bearing source links inert', () => {
  act(() =>
    root.render(
      React.createElement(MarkdownViewer, {
        text: '[bad](http://name:secret@example.test) [local](/foo) [file](file:///tmp/x)',
        dialect: 'markdown',
      }),
    ),
  );
  expect(container.querySelector('button,a')).toBeNull();
});
it('reviews an HTTP address in an Ask answer without navigating on cancellation', async () => {
  show('[Read](http://example.org/ask)');
  await act(async () => container.querySelector<HTMLButtonElement>('.markdown-link')!.click());
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('http://example.org/ask');
  await act(async () =>
    Array.from(dialog!.querySelectorAll('button'))
      .find((b) => b.textContent === 'Cancel')!
      .click(),
  );
  expect(openExternal).not.toHaveBeenCalled();
});
it('extracts readable previews from the grammar without raw HTML, URLs or truncated syntax', () => {
  const source =
    '# Heading\n\n**words** [label](https://example.com) `code`\n\n| A | B |\n| --- | --- |\n| C | D |\n\n<script>omit me</script>';
  expect(readableMarkdown(source)).toBe('Heading words label code A B C D');
  expect(markdownPreview(source, 13)).toBe('Heading words…');
  expect(markdownPreview('**abc**', 3)).toBe('abc');
  expect(source).toContain('**words**');
});
it('protects punctuation-heavy IDs, restores unknown literals, and numbers eligible prose across blocks', () => {
  const id = 'content:gmail:<ana@work.test>:a_*[b]|c';
  const token = `{{cite:${id}}}`;
  const second = '{{cite:content:notes:2}}';
  const unknown = '{{cite:unknown:<address@host>_*}}';
  const text = `BRIEFCITATION0END\n\n# *${token}*\n\n> ${second}\n\n| Evidence |\n| --- |\n| ${token} |\n\n${unknown}\n\n\`${second}\`\n\n\`\`\`\n${token}\n\`\`\`\n\n[label ${second}](https://example.com/${token})\n\n[forged](/ask/chat/sources/copy)`;
  const document = renderMarkdownDocument(text, {
    streaming: false,
    titleById: new Map([
      [id, 'Anna'],
      ['content:notes:2', 'Notes'],
    ]),
    hrefById: new Map([[id, '/ask/chat/sources/frozen']]),
  });
  act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(MarkdownViewer, { document }))));
  expect(document.cited).toEqual([id, 'content:notes:2']);
  expect([...container.querySelectorAll('.citation-chip__number')].map((chip) => chip.textContent)).toEqual([
    '1',
    '2',
    '1',
  ]);
  expect(container.querySelector('h1 em a')?.getAttribute('href')).toBe('/ask/chat/sources/frozen');
  expect(container.textContent).toContain('BRIEFCITATION0END');
  expect(container.textContent).toContain(unknown);
  expect(container.querySelector('pre')?.textContent).toContain(token);
  expect(container.querySelector('code')?.textContent).toBe(second);
  expect(container.querySelector('.markdown-link .citation-chip')).toBeNull();
  expect(container.querySelector('a[href="/ask/chat/sources/copy"]')).toBeNull();
});
it('excludes code/link-only citations from the Sources order and re-evaluates an accumulated stream', () => {
  const token = '{{cite:content:gmail:1}}';
  const titles = new Map([['content:gmail:1', 'One']]);
  expect(
    renderMarkdownDocument(`\`${token}\` [${token}](https://example.com)`, { streaming: false, titleById: titles })
      .cited,
  ).toEqual([]);
  for (const prefix of [
    '# Ready\n\n**bold',
    '# Ready\n\n**bold** {{',
    '# Ready\n\n**bold** {{cite:content:gmail:',
    `# Ready\n\n**bold** ${token}`,
  ]) {
    const document = renderMarkdownDocument(prefix, { streaming: true, titleById: titles });
    act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(MarkdownViewer, { document }))));
    expect(container.querySelector('h1')?.textContent).toBe('Ready');
    expect(container.textContent).not.toContain('{{');
  }
  expect(container.querySelectorAll('.citation-chip')).toHaveLength(1);
  const terminal = renderMarkdownDocument('**bold** {{cite:unfinished', { streaming: false, titleById: titles });
  act(() => root.render(React.createElement(MarkdownViewer, { document: terminal })));
  expect(container.textContent).toContain('{{cite:unfinished');
});

it('avoids an author-supplied marker even when the document nonce collides', () => {
  const uuid = '00000000-0000-4000-8000-000000000000';
  const nonce = vi.spyOn(crypto, 'randomUUID').mockReturnValue(uuid);
  try {
    const marker = `BRIEFCITATION${uuid.replaceAll('-', '')}X0END`;
    const document = renderMarkdownDocument(`${marker} {{cite:content:gmail:1}}`, {
      streaming: false,
      titleById: new Map([['content:gmail:1', 'One']]),
    });
    act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(MarkdownViewer, { document }))));
    expect(container.textContent).toContain(marker);
    expect(container.querySelectorAll('.citation-chip')).toHaveLength(1);
    expect(document.cited).toEqual(['content:gmail:1']);
  } finally {
    nonce.mockRestore();
  }
});

it('reads reference labels and hard breaks while omitting image references and definitions from previews', () => {
  const source =
    '> **Quoted** [reference][link]  \n> after\n\n![hidden inline](https://remote.test/image)\n\n![hidden reference][image]\n\n[link]: https://example.com "destination title"\n[image]: https://remote.test/image';
  expect(readableMarkdown(source)).toBe('Quoted reference after');
  expect(markdownPreview(source, 100)).toBe('Quoted reference after');
  expect(markdownPreview('![hidden](https://remote.test/image)')).toBe('');
});

it('renders authorized non-content citations as inert numbered chips without a destination', () => {
  const document = renderMarkdownDocument('See {{cite:legacy-source}} and {{cite:legacy-source}}.', {
    streaming: false,
    titleById: new Map([['legacy-source', 'Legacy evidence']]),
  });
  act(() => root.render(React.createElement(MarkdownViewer, { document })));
  expect(document.cited).toEqual(['legacy-source']);
  expect([...container.querySelectorAll('.citation-chip__number')].map((chip) => chip.textContent)).toEqual(['1', '1']);
  expect(container.querySelectorAll('.citation-chip[title="Legacy evidence"]')).toHaveLength(2);
  expect(container.querySelector('a, button')).toBeNull();
});

it('keeps incomplete citation tokens literal inside streaming code and link labels', () => {
  for (const text of [
    '```text\n{{cite:unfinished\n```',
    '`{{cite:unfinished`',
    '[{{cite:unfinished](https://example.com)',
  ]) {
    const document = renderMarkdownDocument(text + '\n\nFollowing prose stays visible.', {
      streaming: true,
      titleById: new Map(),
    });
    act(() => root.render(React.createElement(MarkdownViewer, { document })));
    expect(container.textContent).toContain('{{cite:unfinished');
    expect(container.textContent).toContain('Following prose stays visible.');
    expect(document.cited).toEqual([]);
    expect(container.querySelector('.citation-chip')).toBeNull();
  }
});

it('preserves citation-named reference links as literal links without adding Sources', () => {
  const token = '{{cite:content:gmail:1}}';
  const text = `[${token}][] and [label][${token}]\n\n[${token}]: https://example.com`;
  const document = renderMarkdownDocument(text, {
    streaming: false,
    titleById: new Map([['content:gmail:1', 'One']]),
  });
  act(() => root.render(React.createElement(MarkdownViewer, { document })));
  expect([...container.querySelectorAll('.markdown-link')].map((link) => link.textContent)).toEqual([token, 'label']);
  expect(document.cited).toEqual([]);
  expect(container.querySelector('.citation-chip')).toBeNull();
});

it('reuses a document for equivalent citation maps and refreshes changed evidence or accumulated text', () => {
  const id = 'content:gmail:1';
  const token = `{{cite:${id}}}`;
  let document: MarkdownDocument | undefined;
  function ObservedViewer({
    text,
    streaming,
    title,
    href,
  }: {
    text: string;
    streaming: boolean;
    title: string;
    href: string;
  }) {
    document = useMarkdownDocument(text, {
      streaming,
      titleById: new Map([[id, title]]),
      hrefById: new Map([[id, href]]),
    });
    return React.createElement(MarkdownViewer, { document });
  }
  function render(text = token, streaming = true, title = 'One', href = '/ask/chat/sources/one') {
    act(() =>
      root.render(
        React.createElement(MemoryRouter, null, React.createElement(ObservedViewer, { text, streaming, title, href })),
      ),
    );
    return document!;
  }
  const initial = render();
  expect(render()).toBe(initial);
  const titleChanged = render(token, true, 'Two');
  expect(titleChanged).not.toBe(initial);
  expect(container.querySelector('.citation-chip')?.getAttribute('title')).toBe('Two');
  const hrefChanged = render(token, true, 'Two', '/ask/chat/sources/two');
  expect(hrefChanged).not.toBe(titleChanged);
  expect(container.querySelector('a.citation-chip')?.getAttribute('href')).toBe('/ask/chat/sources/two');
  const textChanged = render(`# Updated\n\n${token} {{cite:unfinished`, true, 'Two', '/ask/chat/sources/two');
  expect(textChanged).not.toBe(hrefChanged);
  expect(container.querySelector('h1')?.textContent).toBe('Updated');
  expect(container.textContent).not.toContain('{{cite:unfinished');
  expect(render(`# Updated\n\n${token} {{cite:unfinished`, false, 'Two', '/ask/chat/sources/two')).not.toBe(
    textChanged,
  );
  expect(container.textContent).toContain('{{cite:unfinished');
});

it('keeps a focused code block and table when the document is parsed again', () => {
  // A streaming answer gains text, and a source body can get new link targets: each parses the document again.
  const start = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```\n' + 'code'.repeat(50) + '\n```';
  const targets = (): WikilinkTargets => ({ resolved: new Map(), open: vi.fn() });
  act(() => root.render(React.createElement(MarkdownViewer, { text: start, wikilinks: targets() })));
  const pre = container.querySelector<HTMLElement>('pre')!;
  const table = container.querySelector<HTMLElement>('.markdown-table')!;
  pre.focus();
  act(() => root.render(React.createElement(MarkdownViewer, { text: start, wikilinks: targets() })));
  expect(container.querySelector('pre')).toBe(pre);
  expect(document.activeElement).toBe(pre);
  act(() => root.render(React.createElement(MarkdownViewer, { text: `${start}\n\nMore text`, wikilinks: targets() })));
  expect(container.querySelector('pre')).toBe(pre);
  expect(container.querySelector('.markdown-table')).toBe(table);
  expect(document.activeElement).toBe(pre);
});

it('keeps source/model media capabilities inert in text and frozen citation documents', () => {
  const contentMedia = vi.fn();
  setBriefForTests({ openExternal, contentMedia });
  const local = `brief-media://content/${'a'.repeat(64)}/${'b'.repeat(64)}`;
  const text = `# Saved evidence\n\n![local](${local}) ![file](file:///private/photo.png)\n\n[forged media](${local}) <video src="${local}"></video>\n\n**Readable** {{cite:record}}`;
  const document = renderMarkdownDocument(text, {
    streaming: false,
    titleById: new Map([['record', 'Frozen source']]),
    hrefById: new Map([['record', '/ask/chat/sources/saved']]),
  });
  act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(MarkdownViewer, { document }))));
  expect(container.querySelector('img,video,audio,iframe,object,embed')).toBeNull();
  expect(container.querySelector('strong')?.textContent).toBe('Readable');
  expect(container.querySelector('a.citation-chip')?.getAttribute('href')).toBe('/ask/chat/sources/saved');
  expect(contentMedia).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
});

it("shows a wikilink's display text, else its target, never the brackets", () => {
  show('See [[Project Plan#Risks|the risks]], [[Budget]] and [[Plan#Scope]].');
  const links = [...container.querySelectorAll('.wikilink')].map((l) => l.textContent);
  expect(links).toEqual(['the risks', 'Budget', 'Plan#Scope']);
  expect(container.textContent).not.toContain('[[');
  expect(container.querySelector('a,button')).toBeNull();
});
it('shows an embed as a labelled reference and loads nothing', () => {
  show('![[diagram.png]] ![[clip.webm|640x480]] ![[Other note]]');
  expect([...container.querySelectorAll('.wikiembed')].map((e) => e.textContent)).toEqual([
    'Embedded: diagram.png',
    'Embedded: clip.webm',
    'Embedded: Other note',
  ]);
  expect(container.querySelector('img,video,audio,iframe,object,embed,a,source')).toBeNull();
});
it('keeps wikilinks inside code literal', () => {
  show('`[[inline]]`\n\n```\n[[fenced]] ![[a.png]]\n```');
  expect(container.querySelector('code')?.textContent).toBe('[[inline]]');
  expect(container.querySelector('pre')?.textContent).toContain('[[fenced]] ![[a.png]]');
  expect(container.querySelector('.wikilink,.wikiembed')).toBeNull();
});
it('opens a resolved wikilink only in a live reader, by pointer or keyboard, and never externally', async () => {
  const open = vi.fn();
  const wikilinks = {
    resolved: new Map([
      [1, { title: 'Budget' }],
      [2, { title: 'Spec' }],
    ]),
    open,
  };
  // [[#Self]] takes no number: stored links skip it.
  act(() =>
    root.render(
      React.createElement(MarkdownViewer, {
        text: '[[Missing]] [[#Self]] [[Budget|the budget]] ![[Spec]] ![[a.png]]',
        wikilinks,
      }),
    ),
  );
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button.wikilink')];
  // The accessible name stays the visible label; the title names the note it opens.
  expect(buttons.map((b) => [b.textContent, b.getAttribute('title'), b.getAttribute('aria-label')])).toEqual([
    ['the budget', 'Open note Budget', null],
    ['Embedded: Spec', 'Open note Spec', null],
  ]);
  expect(container.querySelector('span.wikilink')?.textContent).toBe('Missing');
  buttons[0]!.focus();
  expect(document.activeElement).toBe(buttons[0]);
  await act(async () => buttons[0]!.click());
  expect(open).toHaveBeenCalledWith(1);
  expect(openExternal).not.toHaveBeenCalled();
});
it("leaves a saved copy's wikilink a label that navigates nowhere", () => {
  show('A saved copy: [[Budget]]');
  expect(container.querySelector('button,a')).toBeNull();
  expect(container.querySelector('.wikilink')?.textContent).toBe('Budget');
});
it('previews wikilinks and embeds as readable text', () => {
  expect(readableMarkdown('[[Project Plan#Risks|the risks]] and [[Budget]] ![[diagram.png]] `[[code]]`')).toBe(
    'the risks and Budget diagram.png [[code]]',
  );
});

// ─── Source dialects (preserve-source-formatting 3.1) ───────────────────────

function showIn(text: string, dialect: BodyDialect, wikilinks?: WikilinkTargets) {
  act(() => root.render(React.createElement(MarkdownViewer, { text, dialect, wikilinks })));
}

it('shows plain text that looks like Markdown as typed, one line per line', () => {
  showIn('1) Sushi\n# 1 pick is tacos\nPut <your name> on the booking', 'literal');
  expect(container.querySelector('.markdown-viewer')?.getAttribute('data-dialect')).toBe('literal');
  expect(container.querySelectorAll('br')).toHaveLength(2);
  expect(container.querySelector('ol,h1')).toBeNull();
  expect(container.textContent).toContain('<your name>');
  expect(container.textContent).toBe('1) Sushi\n# 1 pick is tacos\nPut <your name> on the booking');
});

it('shows each line of a plain-text signature and no heading', () => {
  showIn('Thanks,\nAna\n--\nAna Costa\nProduct lead\nExample Co', 'literal');
  expect(container.querySelectorAll('br')).toHaveLength(5);
  expect(container.querySelector('h1,h2')).toBeNull();
  const lines = container.querySelector('p')?.textContent?.split('\n');
  expect(lines).toEqual(['Thanks,', 'Ana', '--', 'Ana Costa', 'Product lead', 'Example Co']);
});

it('shows WhatsApp marks, its list and its code after the list', () => {
  showIn(
    '*Saturday plan*\nMeet at _10:30_ at the station\n~Bring cash~ card is fine\n- tickets\n- snacks\nBooking code: ```A7-221```',
    'whatsapp',
  );
  expect([...container.querySelectorAll('strong')].map((e) => e.textContent)).toEqual(['Saturday plan']);
  expect([...container.querySelectorAll('em')].map((e) => e.textContent)).toEqual(['10:30']);
  expect([...container.querySelectorAll('del')].map((e) => e.textContent)).toEqual(['Bring cash']);
  expect(container.querySelectorAll('ul')).toHaveLength(1);
  expect([...container.querySelectorAll('ul > li')].map((e) => e.textContent)).toEqual(['tickets', 'snacks']);
  const code = container.querySelector('code');
  expect(code?.textContent).toBe('A7-221');
  expect(code?.closest('ul')).toBeNull();
});

it('shows a Slack nested list with its levels', () => {
  showIn('Intro:\n• First\n    ◦ Nested A\n    ◦ Nested B\n• Second', 'slack');
  const top = container.querySelector('.markdown-viewer > ul');
  expect(top?.querySelectorAll(':scope > li')).toHaveLength(2);
  expect(top?.querySelector(':scope > li')?.querySelectorAll(':scope > ul > li')).toHaveLength(2);
  expect(container.querySelector('p')?.textContent).toBe('Intro:');
});

it('renders an Obsidian callout and highlight, and keeps a resolved wikilink a button', () => {
  const open = vi.fn();
  showIn('> [!warning] Deadline\n> Freeze is ==Friday==\n\nSee [[Budget]]', 'obsidian', {
    resolved: new Map([[0, { title: 'Budget' }]]),
    open,
  });
  const callout = container.querySelector('.markdown-callout[data-callout="warning"]');
  expect(callout?.querySelector('.markdown-callout__type')?.textContent).toBe('Warning');
  expect(callout?.querySelector('.markdown-callout__title')?.textContent).toBe('Deadline');
  expect(callout?.querySelector('mark.markdown-highlight')?.textContent).toBe('Friday');
  expect(container.textContent).not.toContain('[!warning]');
  expect(container.querySelector('button.wikilink')?.textContent).toBe('Budget');
});

it('keeps an answer without a dialect as one paragraph with no line break', () => {
  show('one\ntwo');
  expect(container.querySelectorAll('p')).toHaveLength(1);
  expect(container.querySelector('br')).toBeNull();
  expect(container.querySelector('.markdown-viewer')?.hasAttribute('data-dialect')).toBe(false);
});

it('shows hostile plain text as text, with no image, link or button', () => {
  showIn('<img src=x onerror=alert(1)>\n[x](javascript:alert(1))', 'literal');
  expect(container.querySelector('img,a,button')).toBeNull();
  expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  expect(container.textContent).toContain('[x](javascript:alert(1))');
});

it('keeps a bare HTTPS URL in plain text an external link button', async () => {
  showIn('see https://example.com/a', 'literal');
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('.markdown-link')];
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0]!.click());
  expect(openExternal).toHaveBeenCalledWith('https://example.com/a');
});

it('renders a Slack body cut at 16,384 characters inside a fence', () => {
  const body = ('note line\n```\n' + 'const a = 1;\n'.repeat(2000)).slice(0, 16_384);
  expect(() => showIn(body, 'slack')).not.toThrow();
  expect(container.textContent).toContain('note line');
  expect(container.querySelector('pre')?.textContent).toContain('const a = 1;');
});

it('renders again when only the dialect changes', () => {
  show('one\ntwo');
  expect(container.querySelector('br')).toBeNull();
  showIn('one\ntwo', 'literal');
  expect(container.querySelectorAll('br')).toHaveLength(1);
  expect(container.querySelector('.markdown-viewer')?.getAttribute('data-dialect')).toBe('literal');
});

it('sets no dialect attribute when a prepared document is passed', () => {
  const document = renderMarkdownDocument('one\ntwo');
  act(() => root.render(React.createElement(MarkdownViewer, { document, dialect: 'literal' })));
  expect(container.querySelector('.markdown-viewer')?.hasAttribute('data-dialect')).toBe(false);
  expect(container.querySelector('br')).toBeNull();
});

// add-slack-custom-emoji-images D6: a saved custom emoji shows as an inline image in place of its code.
const ID = '0123456789abcdef0123456789abcdef';
const EMOJI = {
  'chef-kiss': { image: ID, animated: false },
  'shipit-now': { char: '🚀' },
  ありがとう: { image: 'f'.repeat(32), animated: false },
} as const;
function showEmoji(text: string, emoji: Parameters<typeof MarkdownViewer>[0]['emoji'] = EMOJI) {
  act(() => root.render(React.createElement(MarkdownViewer, { text, dialect: 'slack', emoji })));
}
const images = () => [...container.querySelectorAll('img')];

it('shows a saved custom emoji as one inline image whose alternative text is the code', () => {
  showEmoji('Nice :chef-kiss: work');
  expect(images()).toHaveLength(1);
  const img = images()[0]!;
  expect(img.className).toBe('markdown-emoji');
  expect(img.getAttribute('src')).toBe(`brief-emoji://e/${ID}`);
  expect(img.getAttribute('alt')).toBe(':chef-kiss:');
  expect(container.querySelector('p')?.textContent).toBe('Nice  work');
});

it('shows the character for an alias of a standard emoji, and an image for a name in another script', () => {
  showEmoji('Go :shipit-now: :ありがとう:');
  expect(container.querySelector('p')?.textContent).toBe('Go 🚀 ');
  expect(images().map((i) => i.getAttribute('alt'))).toEqual([':ありがとう:']);
});

it('keeps a code that is not in the map as typed, and a standard emoji as its character', () => {
  showEmoji('So :other: :tada: :chef-kiss:');
  expect(container.querySelector('p')?.textContent).toBe('So :other: 🎉 ');
  expect(images()).toHaveLength(1);
});

// Review Focus 5: a code where it is not an emoji.
it.each([
  ['inline code', '`:chef-kiss:`'],
  ['a code block', '```\n:chef-kiss:\n```'],
  ['a link address', 'see <https://a.test/:chef-kiss:|the page>'],
  ['a bare link', 'see https://a.test/:chef-kiss:'],
  ['a time', 'at 10:30:45 and a:chef-kiss:b'],
])('renders no image for the code inside %s', (_label, text) => {
  showEmoji(text);
  expect(images()).toHaveLength(0);
  expect(container.textContent).toContain(text.includes('10:30:45') ? '10:30:45' : 'chef-kiss');
});

it('still renders no image from Markdown image syntax or from raw HTML', () => {
  showEmoji('![x](https://a.test/x.png) <img src="https://a.test/y.png"> :chef-kiss:');
  expect(images().map((i) => i.getAttribute('src'))).toEqual([`brief-emoji://e/${ID}`]);
});

it('renders no image when no map is passed, in a Slack body and in an Ask answer', () => {
  showIn('Nice :chef-kiss:', 'slack');
  expect(images()).toHaveLength(0);
  expect(container.textContent).toContain(':chef-kiss:');
  show('Nice :chef-kiss:');
  expect(images()).toHaveLength(0);
});

it('shows codes that touch each other and a code inside a list item', () => {
  showEmoji(':chef-kiss::chef-kiss: and\n• item :chef-kiss: here');
  expect(images()).toHaveLength(3);
  expect(container.querySelector('p')?.textContent).toBe(' and');
  expect(container.querySelector('li img')).not.toBeNull();
  expect(container.querySelector('li')?.textContent).toBe('item  here');
});
