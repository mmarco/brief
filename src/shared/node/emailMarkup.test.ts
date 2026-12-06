import { describe, expect, it, vi } from 'vitest';
import { importEmailHtml, renderEmailMarkdown } from './emailMarkup';

describe('formatted email rendering', () => {
  it('preserves Unicode and does not execute or fetch authored/pasted content', () => {
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network-forbidden'));
    const evaluate = vi.spyOn(globalThis, 'eval').mockImplementation(() => {
      throw new Error('evaluation-forbidden');
    });
    try {
      expect(renderEmailMarkdown('Olá 🌍 — 你好')).toMatchObject({ kind: 'ok', text: 'Olá 🌍 — 你好' });
      expect(renderEmailMarkdown('{fetch("https://example.com")}').kind).toBe('unsupported');
      importEmailHtml('<img src="https://example.com/pixel"><script>fetch("https://example.com")</script>');
      expect(network).not.toHaveBeenCalled();
      expect(evaluate).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
      evaluate.mockRestore();
    }
  });

  it('renders common formatting as email HTML and readable text', () => {
    const result = renderEmailMarkdown(
      '# Hello\n\n**Bold** and _italic_ and ~~old~~.\n\n- One\n  - Nested\n\n1. First\n\n> Quoted\n\n[Named](https://example.com)\n\n`code`\n\n```ts\nconst x = 1;\n```',
    );
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('Expected supported Markdown');
    for (const fragment of [
      '<h1',
      '<strong>Bold</strong>',
      '<em>italic</em>',
      '<del>old</del>',
      '<ul',
      '<ol',
      '<blockquote',
      'href="https://example.com"',
      '<pre',
      '<code',
    ]) {
      expect(result.html).toContain(fragment);
    }
    expect(result.text).toContain('Bold and italic and old.');
    expect(result.text).toContain('Named (https://example.com)');
    expect(result.text).toContain('const x = 1;');
    expect(result.html).not.toContain('**Bold**');
    expect(result.semanticFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it('renders a simple table without editor markup', () => {
    const result = renderEmailMarkdown('| Name | Value |\n| --- | --- |\n| Ana | 3 |');
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('Expected supported table');
    expect(result.html).toContain('<table');
    expect(result.html).toContain('<td>Ana</td>');
    expect(result.text).toContain('Ana\t3');
    expect(result.html).not.toContain('data-lexical');
  });

  it.each([
    'import X from "x"\n\n<X />',
    '{globalThis.fetch("https://example.com")}',
    '<script>alert(1)</script>',
    '![Image](https://example.com/pixel.png)',
    '[Unsafe](javascript:alert)',
    '[Local](file:///private/test)',
  ])('rejects unsupported or active authoring syntax: %s', (markdown) => {
    expect(renderEmailMarkdown(markdown).kind).toBe('unsupported');
  });

  it('keeps executable-looking text inert inside code', () => {
    const result = renderEmailMarkdown('```html\n<script>{danger()}</script>\n```');
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('Expected inert code');
    expect(result.html).toMatch(/(?:&lt;|&#x3[cC];)script>/);
    expect(result.html).not.toContain('<script>');
  });

  it('refuses oversized input before parsing', () => {
    expect(renderEmailMarkdown('x'.repeat(1_048_577))).toEqual({ kind: 'unsupported', reasons: ['body-too-large'] });
  });

  it('keeps a code block separated from the following paragraph in plain email', () => {
    const result = renderEmailMarkdown('```\none\n```\n\nNext');
    expect(result).toMatchObject({ kind: 'ok', text: 'one\n\nNext' });
  });
});

describe('provider HTML import', () => {
  it('rejects provider bodies over the compose limit before conversion', () => {
    const imported = importEmailHtml('x'.repeat(1_048_577));
    expect(imported.lossyFeatures).toEqual(['body-too-large']);
    expect(imported.markdown.length).toBe(0);
  });

  it('imports formatted text through the existing safe converter', () => {
    expect(importEmailHtml('<p>Hello <strong>Ana</strong></p><ul><li>One</li></ul>')).toEqual({
      markdown: 'Hello **Ana**\n\n- One',
      lossyFeatures: [],
    });
  });

  it('reports and removes remote images, inline resources and executable markup', () => {
    const imported = importEmailHtml(
      '<p>Keep me</p><img alt="Logo" src="https://example.com/pixel"><img src="cid:secret"><script>danger()</script>',
    );
    expect(imported.markdown).toContain('Keep me');
    expect(imported.markdown).not.toContain('https://example.com/pixel');
    expect(imported.markdown).not.toContain('cid:secret');
    expect(imported.markdown).not.toContain('danger()');
    expect(imported.lossyFeatures).toEqual(expect.arrayContaining(['remote-image', 'inline-image', 'active-content']));
  });

  it('reports unsupported rich structure before an editable copy can be saved', () => {
    const imported = importEmailHtml('<table><tr><td>Cell</td></tr></table><p style="color:red">Colored</p>');
    expect(imported.lossyFeatures).toEqual(expect.arrayContaining(['table', 'custom-style']));
    expect(imported.markdown).toContain('Cell');
  });
});
