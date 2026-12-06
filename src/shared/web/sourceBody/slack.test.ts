// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { slackBodyToMarkdown } from './slack';
import { comparableText, renderBody } from './testing';

const TICKS = '```';
const render = (text: string) => renderBody(slackBodyToMarkdown(text));
const texts = (body: ReturnType<typeof renderBody>, selector: string) =>
  [...body.querySelectorAll(selector)].map((node) => node.textContent);

describe('slackBodyToMarkdown', () => {
  it('nests bullets by their indentation and keeps the intro a paragraph', () => {
    const body = render('Intro:\n• First\n    ◦ Nested A\n    ◦ Nested B\n• Second');
    const top = body.querySelector('ul');
    expect(top?.querySelectorAll(':scope > li')).toHaveLength(2);
    const first = top?.querySelector(':scope > li');
    expect(first?.querySelectorAll(':scope > ul > li')).toHaveLength(2);
    expect(texts(body, 'ul ul > li')).toEqual(['Nested A', 'Nested B']);
    expect(body.querySelector('p')?.textContent).toBe('Intro:');
    expect(body.querySelector('p + ul')).not.toBeNull();
  });

  it('ends a quote at its line and keeps a mention, an emoji and inline code', () => {
    const body = render('> Why?\nAgree with **@Ana Costa** :+1: run `npm run check` first');
    expect(body.querySelector('blockquote')?.textContent?.trim()).toBe('Why?');
    expect(texts(body, 'strong')).toEqual(['@Ana Costa']);
    expect(body.querySelector('strong')?.closest('blockquote')).toBeNull();
    expect(body.textContent).toContain('👍');
    expect(texts(body, 'code')).toEqual(['npm run check']);
  });

  it('moves a fence that shares a line with code to its own line', () => {
    const body = render(`${TICKS}git pull --rebase\nnpm test${TICKS}`);
    expect(body.querySelectorAll('pre')).toHaveLength(1);
    expect(body.querySelector('pre')?.textContent).toBe('git pull --rebase\nnpm test\n');
  });

  it('opens a fence at the end of a text line', () => {
    const body = render(`Logs:${TICKS}\nerror :+1: *x*\n${TICKS}\nafter`);
    expect(body.querySelector('pre')?.textContent).toBe('error :+1: *x*\n');
    expect(comparableText(body.textContent)).toBe('Logs:error :+1: *x*after');
  });

  it('keeps the link and strike that slackText wrote', () => {
    const body = render('see [the doc](https://x.io/a) and ~~gone~~');
    expect(texts(body, 'a')).toEqual(['the doc']);
    expect(texts(body, 'del')).toEqual(['gone']);
  });

  it('keeps a link whose label holds marks and whose address holds parentheses', () => {
    const body = render('[WIP] read [a **big** doc](https://en.wikipedia.org/wiki/Foo_(bar)) now');
    expect(texts(body, 'a')).toEqual(['a big doc']);
    expect(texts(body, 'a strong')).toEqual(['big']);
    expect(comparableText(body.textContent)).toBe('[WIP] read a big doc now');
  });

  it('keeps a bold mention inside a strike span and a plain mention inside a bold span', () => {
    const struck = render('~~**@Ana Costa** left~~');
    expect(texts(struck, 'del')).toEqual(['@Ana Costa left']);
    expect(texts(struck, 'del strong')).toEqual(['@Ana Costa']);
    expect(texts(render('**hi @Ana Costa**'), 'strong')).toEqual(['hi @Ana Costa']);
  });

  it('shows Slack italic and keeps an underscore inside a word as typed', () => {
    const body = render('_soon_ and snake_case_name');
    expect(texts(body, 'em')).toEqual(['soon']);
    expect(comparableText(body.textContent)).toBe('soon and snake_case_name');
  });

  it('keeps the number of a numbered item', () => {
    const body = render('3. three\n4. four\n9. nine');
    expect(texts(body, 'ol > li')).toEqual(['three', 'four', 'nine']);
    expect([...body.querySelectorAll('ol')].map((list) => (list as unknown as { start: number }).start)).toEqual([
      3, 9,
    ]);
  });

  it('shows a deep bullet with no parent as a list item, not as code', () => {
    const body = render('        ▪ deep');
    expect(texts(body, 'li')).toEqual(['deep']);
    expect(body.querySelector('pre')).toBeNull();
  });

  for (const input of ['a • b', '# not a heading', 'Thanks\n--', '<b>x</b>', '1) x']) {
    it(`shows ${JSON.stringify(input)} as typed`, () => {
      const body = render(input);
      for (const tag of ['ul', 'h1', 'h2', 'ol']) expect(body.querySelector(tag), tag).toBeNull();
      expect(comparableText(body.textContent)).toBe(input.replace('\n', ''));
    });
  }

  it('changes only the real emoji code', () => {
    const body = render('at 10:30:45 see https://x.io/a:smile:b and :+1::skin-tone-3: and `:+1:`');
    expect(comparableText(body.textContent)).toBe('at 10:30:45 see https://x.io/a:smile:b and 👍🏼 and :+1:');
    expect(texts(body, 'a')).toEqual(['https://x.io/a:smile:b']);
  });

  it('shows all text of a body cut inside an open fence', () => {
    const body = render(`Run this:\n${TICKS}git pull\nnpm te`);
    expect(comparableText(body.textContent)).toBe('Run this:git pullnpm te');
    expect(body.querySelector('pre')?.textContent).toContain('npm te');
  });

  it('shows all text of a body cut inside a mark or a link', () => {
    const body = render('**bold and [the d');
    expect(comparableText(body.textContent)).toBe('**bold and [the d');
    expect(body.querySelector('strong')).toBeNull();
  });

  // Review 1, finding 1: a message stored before slackText checked for a
  // space inside the marks holds `**`/`~~` around spaced text.
  for (const [stored, typed] of [
    ['2 ** 3 ** 4', '2 * 3 * 4'],
    ['a ~~ b ~~ c', 'a ~ b ~ c'],
    ['** not bold **', '* not bold *'],
  ] as const) {
    it(`shows the stored ${JSON.stringify(stored)} as the typed ${JSON.stringify(typed)}`, () => {
      const body = render(stored);
      for (const tag of ['strong', 'em', 'del', 'ul']) expect(body.querySelector(tag), tag).toBeNull();
      expect(comparableText(body.textContent)).toBe(typed);
    });
  }

  // Review 1, finding 2: Markdown cannot open or close `**` here, so the name shows without marks.
  for (const [stored, shown] of [
    ['お疲れ様です**@Ana Costa**', 'お疲れ様です@Ana Costa'],
    ['thanks**@Ana**!', 'thanks@Ana!'],
    ['**@Ana (PM)**さん', '@Ana (PM)さん'],
  ] as const) {
    it(`shows ${JSON.stringify(stored)} with no stray marks`, () => {
      expect(comparableText(render(stored).textContent)).toBe(shown);
    });
  }

  it('still shows a bold mention between spaces and in a word', () => {
    expect(texts(render('hi **@Ana** there'), 'strong')).toEqual(['@Ana']);
    expect(texts(render('a**b**c'), 'strong')).toEqual(['b']);
  });

  it('keeps a link whole inside an italic span when the link holds an underscore', () => {
    const body = render('_see https://x.io/a_.b now_');
    expect(texts(body, 'a')).toEqual(['https://x.io/a_.b']);
    expect(texts(body, 'em')).toEqual(['see https://x.io/a_.b now']);
  });

  it('keeps a link whole inside a bold span when the link holds an asterisk', () => {
    const body = render('**see https://x.io/a**b now**');
    expect(texts(body, 'a')).toEqual(['https://x.io/a**b']);
  });

  it('shows a numbered line with a leading zero as typed', () => {
    const body = render('01. first\n007. bond');
    expect(body.querySelector('ol')).toBeNull();
    expect(comparableText(body.textContent)).toBe('01. first007. bond');
  });

  it('opens no code block for a fence in the middle of a sentence', () => {
    const body = render(`Wrap code in ${TICKS} like this\nnext line\n**bold** here`);
    expect(body.querySelector('pre')).toBeNull();
    expect(texts(body, 'strong')).toEqual(['bold']);
    expect(comparableText(body.textContent)).toBe(`Wrap code in ${TICKS} like thisnext linebold here`);
  });

  it('opens a code block after text when a later line closes it', () => {
    const body = render(`try ${TICKS}git pull\nnpm test${TICKS}\nthen **this**`);
    expect(texts(body, 'pre')).toEqual(['git pull\nnpm test\n']);
    expect(comparableText(body.querySelector('p')?.textContent ?? null).trim()).toBe('try');
    expect(texts(body, 'strong')).toEqual(['this']);
    expect(body.querySelector('pre strong')).toBeNull();
  });

  it('makes no image from a Slack image link', () => {
    const body = render('![a](https://x.io/a.png)');
    expect(body.querySelector('img')).toBeNull();
    expect(texts(body, 'a')).toEqual(['a']);
  });

  for (const [name, body] of [
    ['underscores and links', '_a [b](https://x.io/_c_) d_ '.repeat(142_858)],
    ['spaced marks', '** a ** ~~ b ~~ '.repeat(250_000)],
    ['fences after text', `a ${TICKS}b\n`.repeat(666_667)],
    ['colons and backticks', ':`'.repeat(2_000_000)],
    ['fences', `${TICKS}:`.repeat(1_000_000)],
    ['open marks', '[**~~_'.repeat(666_667)],
  ] as const) {
    it(`converts a 4,000,000-character body of ${name} within 2 s`, () => {
      const started = performance.now();
      slackBodyToMarkdown(body);
      expect(performance.now() - started).toBeLessThan(2000);
    });
  }
});
