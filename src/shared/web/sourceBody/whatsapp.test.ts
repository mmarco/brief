// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { whatsappToMarkdown } from './whatsapp';
import { comparableText, renderBody } from './testing';

const TICKS = '```';
const render = (text: string) => renderBody(whatsappToMarkdown(text));
const texts = (body: ReturnType<typeof renderBody>, selector: string) =>
  [...body.querySelectorAll(selector)].map((node) => node.textContent);

describe('whatsappToMarkdown', () => {
  it('shows WhatsApp marks, a list and code as WhatsApp does', () => {
    const body = render(
      `*Saturday plan*\nMeet at _10:30_ at the station\n~Bring cash~ card is fine\n- tickets\n- snacks\nBooking code: ${TICKS}A7-221${TICKS}`,
    );
    expect(texts(body, 'strong')).toEqual(['Saturday plan']);
    expect(texts(body, 'em')).toEqual(['10:30']);
    expect(texts(body, 'del')).toEqual(['Bring cash']);
    expect(body.querySelectorAll('ul')).toHaveLength(1);
    expect(texts(body, 'ul > li')).toEqual(['tickets', 'snacks']);
    const code = body.querySelector('code');
    expect(code?.textContent).toBe('A7-221');
    expect(code?.closest('ul')).toBeNull();
  });

  it('ends a quote at its last quote line', () => {
    const body = render('> quoted\nreply');
    expect(body.querySelector('blockquote')?.textContent?.trim()).toBe('quoted');
    expect(comparableText(body.textContent)).toContain('reply');
    expect(body.querySelector('blockquote')?.textContent).not.toContain('reply');
  });

  it('keeps the number of a numbered item', () => {
    const body = render('3. three\n4. four\n9. nine');
    expect(texts(body, 'ol > li')).toEqual(['three', 'four', 'nine']);
    expect([...body.querySelectorAll('ol')].map((list) => (list as unknown as { start: number }).start)).toEqual([
      3, 9,
    ]);
  });

  it('shows a numbered line with a leading zero as typed', () => {
    const body = render('01. first\n007. bond');
    expect(body.querySelector('ol')).toBeNull();
    expect(comparableText(body.textContent)).toBe('01. first007. bond');
  });

  for (const input of ['2 * 3 * 4', 'snake_case_name', 'a ~ b', 'a * not bold * b', '# heading?']) {
    it(`shows ${JSON.stringify(input)} as typed`, () => {
      const body = render(input);
      for (const tag of ['strong', 'em', 'del', 'h1']) expect(body.querySelector(tag), tag).toBeNull();
      expect(comparableText(body.textContent)).toBe(input);
    });
  }

  // The plan lists `* not bold *` with the inputs above. By WhatsApp's own
  // rule a line that starts with `* ` is a bullet, so the line is one list
  // item. The mark rule holds: the asterisk at the end stays text.
  it('reads `* not bold *` as a bullet whose text keeps the last asterisk', () => {
    const body = render('* not bold *');
    for (const tag of ['strong', 'em', 'del', 'h1']) expect(body.querySelector(tag), tag).toBeNull();
    expect(texts(body, 'ul > li')).toEqual(['not bold *']);
  });

  it('shows HTML as typed', () => {
    expect(comparableText(render('<b>x</b>').textContent)).toBe('<b>x</b>');
  });

  it('shows a body cut inside a mark as typed', () => {
    const body = render('*bold and _ital');
    expect(comparableText(body.textContent)).toBe('*bold and _ital');
    expect(body.querySelector('strong')).toBeNull();
  });

  it('keeps a link whole when a mark character is inside it', () => {
    const body = render('_see https://x.io/_a_b and_ ~this~');
    expect(texts(body, 'a')).toEqual(['https://x.io/_a_b']);
    expect(texts(body, 'em')).toEqual(['see https://x.io/_a_b and']);
    expect(texts(body, 'del')).toEqual(['this']);
  });

  it('nests different marks and keeps code literal', () => {
    const body = render('*_both_* and `*not bold*`');
    expect(texts(body, 'strong em')).toEqual(['both']);
    expect(texts(body, 'code')).toEqual(['*not bold*']);
  });

  for (const [name, body] of [
    ['open marks', '*a _b ~c `d '.repeat(400_000)],
    ['marks only', '*_~`'.repeat(1_000_000)],
  ] as const) {
    it(`converts a 4,000,000-character body of ${name} within 2 s`, () => {
      const started = performance.now();
      whatsappToMarkdown(body);
      expect(performance.now() - started).toBeLessThan(2000);
    });
  }
});
