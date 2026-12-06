import { describe, expect, it, vi } from 'vitest';
import { prepareEmailReplyQuote } from './emailReplyQuote';
import { renderEmailMarkdown } from './emailMarkup';

function prepared(source: string) {
  const result = prepareEmailReplyQuote(source);
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('Expected prepared quote');
  const rendered = renderEmailMarkdown(result.markdown);
  if (rendered.kind !== 'ok') throw new Error('Prepared quote must be renderable');
  return { ...rendered, markdown: result.markdown };
}

describe('safe reply quotation', () => {
  it('keeps paragraphs around an image', () => {
    const result = prepared('Before\n\n![Company logo](https://example.invalid/logo)\n\nAfter');
    expect(result.text).toBe(
      '[Quoted content simplified for this reply.]\n\nBefore\n\n[Image omitted: Company logo]\n\nAfter',
    );
    expect(result.html).not.toContain('<img');
    expect(result.html).not.toContain('example.invalid');
    expect(prepared(result.markdown).text).toBe(result.text);
  });

  it('prepares reference images without retaining their destination', () => {
    const result = prepared('Before ![Chart][logo] after\n\n[logo]: https://example.invalid/chart');
    expect(result.text).toContain('Before [Image omitted: Chart] after');
    expect(result.markdown).not.toContain('example.invalid');
  });

  it('escapes hostile alt text and bounds it by Unicode code point', () => {
    const result = prepared('![&lt;script&gt;\\*evil\\* \u202e' + '🌍'.repeat(200) + '](cid:logo)');
    expect(result.html).not.toContain('<script>');
    expect(result.html).not.toContain('<strong>');
    expect(result.text).not.toContain('\u202e');
    const label = /Image omitted: ([\s\S]+)\]/.exec(result.text)?.[1];
    expect(label).toBeDefined();
    expect(Array.from(label!).length).toBeLessThanOrEqual(160);
    expect(label).toMatch(/…$/);
  });

  it.each(['https://example.invalid/x', 'cid:logo', 'data:text/plain,secret', 'file:///secret'])(
    'does not access image resource %s',
    (url) => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('forbidden'));
      try {
        const result = prepared(`![](${url})`);
        expect(result.text).toContain('[Image omitted]');
        expect(result.html).not.toMatch(/<(?:img|a)\b/);
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it('retains nested quotes and literal code without a notice for supported content', () => {
    const result = prepared(
      '> Outer\n>\n> > **Inner**\n\n`![literal](https://example.invalid)`\n\n```js\n{danger()}\n```',
    );
    expect(result.html.match(/<blockquote/g)).toHaveLength(2);
    expect(result.html).toContain('<strong>Inner</strong>');
    expect(result.text).toContain('![literal](https://example.invalid)');
    expect(result.text).toContain('{danger()}');
    expect(result.text).not.toContain('simplified');
  });

  it('marks task state and unsupported containers without losing safe child content', () => {
    const result = prepared(
      '- [x] Done\n- [ ] Pending\n\n<Panel>Safe **child**</Panel>\n\n{danger()}\n\n[Unsafe](javascript:alert)',
    );
    expect(result.text).toContain('[Checked task] Done');
    expect(result.text).toContain('[Unchecked task] Pending');
    expect(result.text).toContain('[Unsupported formatting omitted]');
    expect(result.text).toContain('Safe child');
    expect(result.text).toContain('[Unsupported content omitted]');
    expect(result.text).toContain('Unsafe [Link omitted]');
    expect(result.html).not.toMatch(/<Panel|javascript:|danger\(\)/);
  });

  it('falls back to complete inert text for malformed MDX and untrusted closing fences', () => {
    const source = 'Before\n\n<Component broken={\n\n```\n{danger()}\n```\n\nAfter';
    const result = prepared(source);
    expect(result.text).toContain('[Quoted formatting unavailable; original shown as text.]');
    expect(result.text).toContain(source);
    expect(result.html).toContain('<pre');
    expect(result.html).not.toContain('<Component');
  });

  it('refuses excessive complete output rather than truncating it', () => {
    expect(prepareEmailReplyQuote('x'.repeat(1_048_577))).toEqual({ kind: 'unsupported', reasons: ['body-too-large'] });
    const source = '<Broken {\n' + 'x'.repeat(1_048_560);
    expect(prepareEmailReplyQuote(source)).toMatchObject({ kind: 'unsupported' });
  });

  it('refuses excessive nesting before recursive conversion', () => {
    expect(prepareEmailReplyQuote('> '.repeat(130) + 'deep')).toEqual({
      kind: 'unsupported',
      reasons: ['document-too-complex'],
    });
  });

  it('reserves complexity for the outer reply quotation layer', () => {
    expect(prepareEmailReplyQuote('> '.repeat(126) + 'deep')).toEqual({
      kind: 'unsupported',
      reasons: ['document-too-complex'],
    });
  });
});

it('separates unsupported inline containers from child and neighboring text', () => {
  const result = prepared('Before<Panel><Child>Safe</Child>after</Panel>next');
  expect(result.text.replace(/\s+/gu, ' ')).toContain(
    'Before [Unsupported formatting omitted] [Unsupported formatting omitted] Safe after next',
  );
  expect(result.text).not.toContain('Safeafter');
});
