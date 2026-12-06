/**
 * Preparing stored email HTML for the original view (native-email-rendering D2, D4, D7). Shapes reduced from the
 * real-email validation (Example News, Amazon, Substack, Wayfair, Business Insider), with no personal data.
 */
import { describe, expect, it } from 'vitest';
import { EMAIL_FRAME_CSP, prepareEmailHtml } from './prepare';

const prepare = (html: string, inline: Record<string, string | null> = {}) => {
  const slots: string[] = [];
  const result = prepareEmailHtml({
    html,
    remoteSlot: (url) => {
      slots.push(url);
      return `brief-email-image://g/${slots.length}`;
    },
    inlineSlot: (contentId) => inline[contentId] ?? null,
  });
  return { ...result, requested: slots };
};

describe('prepareEmailHtml — isolation', () => {
  const hostile =
    '<html><head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example">' +
    '<link rel="stylesheet" href="https://evil.example/a.css"><script>alert(1)</script>' +
    '<meta http-equiv="Content-Security-Policy" content="default-src *"></head>' +
    '<body onload="alert(2)"><p onclick="alert(3)">Text</p><form action="https://evil.example"><input name="x"><button>Go</button></form>' +
    '<iframe src="https://evil.example"></iframe><object data="x.swf"></object><embed src="x"><noscript><p>noscript</p></noscript>' +
    '<svg><foreignObject><p>svg</p></foreignObject></svg><a href="javascript:alert(4)">js link</a>' +
    '<a href="https://ok.example/page">ok link</a><a href="file:///etc/passwd">file</a><template><p>t</p></template></body></html>';

  it('removes scripts, handlers, forms, frames, objects, base, meta refresh, link, svg and unsafe links', () => {
    const { html } = prepare(hostile);
    for (const bad of [
      '<script',
      'onload',
      'onclick',
      '<form',
      '<input',
      '<button',
      '<iframe',
      '<object',
      '<embed',
      '<base',
      'refresh',
      '<link',
      'evil.example',
      'foreignObject',
      'javascript:',
      'file:',
      'noscript',
      '<template',
      'default-src *',
    ])
      expect(html).not.toContain(bad);
    expect(html).toContain('Text');
    expect(html).toContain('href="https://ok.example/page"');
  });

  it('starts with the frame CSP meta, even when the email had its own CSP', () => {
    const { html } = prepare(hostile);
    expect(EMAIL_FRAME_CSP).toBe(
      "default-src 'none'; img-src brief-email-image: data:; style-src 'unsafe-inline'; font-src data:",
    );
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<body'));
    expect(html.match(/Content-Security-Policy/g)).toHaveLength(1);
    const content = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
    expect(content?.replace(/&#x27;/g, "'")).toBe(EMAIL_FRAME_CSP);
  });
});

describe('prepareEmailHtml — images', () => {
  it('rewrites img src, the background attribute and CSS url() to slots, and drops srcset', () => {
    const { html, requested } = prepare(
      '<html><head><style>.hero{background-image:url("https://cdn.example/hero.jpg")}</style></head><body>' +
        '<table background="https://cdn.example/bg.png"><tr><td style="background:url(https://cdn.example/td.png) no-repeat">' +
        '<img src="https://cdn.example/logo.png" srcset="https://cdn.example/logo@2x.png 2x" width="186" height="33" alt="Logo">' +
        '</td></tr></table></body></html>',
    );
    expect(requested.sort()).toEqual([
      'https://cdn.example/bg.png',
      'https://cdn.example/hero.jpg',
      'https://cdn.example/logo.png',
      'https://cdn.example/td.png',
    ]);
    expect(html).not.toContain('cdn.example');
    expect(html).not.toMatch(/srcset/i);
    expect(html).toMatch(/<img[^>]*data-brief-src="brief-email-image:\/\/g\/\d"[^>]*>/);
  });

  it('holds each remote image slot in data-brief-src, with no src, for the reader to show', () => {
    const { html } = prepare('<img src="https://a.example/1.png"><img src="https://a.example/2.png">');
    expect(html.match(/data-brief-src="brief-email-image:/g)).toHaveLength(2);
    expect(html).not.toMatch(/<img[^>]* src=/);
  });

  it('removes declared ≤2px and tracker-list images without requesting them', () => {
    const { html, requested, blocked } = prepare(
      '<img src="https://eotrx.substackcdn.com/o/abc/p.gif" width="1" height="1">' +
        '<img src="https://info.example.org/pub/as?_ri_=sample">' +
        '<img src="https://sli.businessinsider.com/imp?s=1">' +
        '<img src="https://pixel.example/a.gif" style="width:2px;height:2px">' +
        '<img src="https://cdn.example/spacer.gif" width="1" height="20">' +
        '<img src="https://info.example.org/assets/logo.png">',
    );
    expect(blocked).toBe(4);
    expect(requested).toEqual(['https://cdn.example/spacer.gif', 'https://info.example.org/assets/logo.png']);
    expect(html).not.toContain('substackcdn');
  });

  it('keeps images under font-size:0 cells and display:none containers', () => {
    const { requested } = prepare(
      '<td style="font-size:0px"><img alt="Amazon logo" src="https://m.media-amazon.com/light.png"></td>' +
        '<div style="display:none"><img class="dark-img" src="https://m.media-amazon.com/dark.png"></div>',
    );
    expect(requested).toEqual(['https://m.media-amazon.com/light.png', 'https://m.media-amazon.com/dark.png']);
  });

  it('maps a held cid image to its inline slot and records the content IDs it used', () => {
    const { html, usedContentIds, requested } = prepare(
      '<img src="cid:logo@x" alt="Logo"><img src="cid:missing@x" alt="Missing">',
      { 'logo@x': 'brief-email-image://g/inline-1' },
    );
    expect(html).toContain('src="brief-email-image://g/inline-1"');
    expect(html).toMatch(/<img[^>]*alt="Missing"[^>]*>/);
    expect(html).not.toContain('cid:');
    expect(usedContentIds).toEqual(['logo@x']);
    expect(requested).toEqual([]);
  });

  it('keeps data:image URLs and drops other data URLs', () => {
    const { html } = prepare('<img src="data:image/png;base64,iVBORw0KGgo="><img src="data:text/html,<b>x</b>">');
    expect(html).toContain('data:image/png;base64');
    expect(html).not.toContain('data:text/html');
  });
});

describe('prepareEmailHtml — styles', () => {
  it('removes @import and @font-face', () => {
    const { html, requested } = prepare(
      '<style>@import url("https://fonts.example/a.css"); @font-face{font-family:X;src:url(https://fonts.example/x.woff)} p{color:red}</style><p>x</p>',
    );
    expect(html).not.toContain('@import');
    expect(html).not.toContain('@font-face');
    expect(html).toContain('color:red');
    expect(requested).toEqual([]);
  });

  it('makes prefers-color-scheme: dark never match and keeps the light rules', () => {
    const { html } = prepare(
      '<style>@media (prefers-color-scheme:dark){.dark-img{display:block!important}}' +
        '@media (prefers-color-scheme: light){.light{display:block}}</style><p>x</p>',
    );
    expect(html).not.toMatch(/prefers-color-scheme:\s*dark/);
    expect(html).toContain('prefers-color-scheme:brief-light-only');
    expect(html).toContain('.light{display:block}');
    expect(html).toMatch(/@media \(min-width:0px\)\{\.light/);
  });

  it('keeps the body attributes and the head styles', () => {
    const { html } = prepare(
      '<html><head><style>.x{color:#c00}</style></head><body bgcolor="#eeeeee" style="margin:0"><p class="x">Hi</p></body></html>',
    );
    expect(html).toMatch(/<body[^>]*bgcolor="#eeeeee"/i);
    expect(html).toContain('.x{color:#c00}');
    expect(html).toContain('<p class="x">Hi</p>');
  });

  it('keeps the visible structure of a table-based email', () => {
    const source =
      '<table width="600" cellpadding="0" cellspacing="0" align="center"><tr><td valign="top" colspan="2">' +
      '<h1>The project update is ready.</h1><a href="https://www.example.org/x" style="background:#c00;color:#fff">Check It Out</a>' +
      '</td></tr><tr><td><ul><li>One</li><li>Two</li></ul></td><td><font color="#333" face="Arial">Questions?</font></td></tr></table>';
    const { html } = prepare(source);
    for (const kept of [
      'width="600"',
      'cellpadding="0"',
      'valign="top"',
      'colspan="2"',
      '<h1>',
      '<li>Two</li>',
      'face="Arial"',
    ])
      expect(html).toContain(kept);
  });
});

// Code review (native-email-rendering): css-tree decodes escapes when it regenerates CSS, so a `<style>` must never
// regain a `<` that could close it, and a malformed cid: reference must not throw.
describe('prepareEmailHtml — hostile CSS and references', () => {
  it('never lets an escaped </style> close the style block', () => {
    for (const css of [
      'a{content:"\\3c/style\\3e<img src=https://e.example/a.png>"}',
      'a{content:"\\3C/STYLE\\3E<form action=https://e.example>"}',
      'a{font-family:"<\\/style><base href=https://e.example/>"}',
    ]) {
      const { html, requested } = prepare(`<style>${css}</style><p>Body</p>`);
      const style = /<style>([\s\S]*?)<\/style>/g;
      const blocks = [...html.matchAll(style)].map((m) => m[1]!);
      expect(blocks.join('')).not.toMatch(/</);
      expect(html).not.toMatch(/<(img|form|base)\b/i);
      expect(requested).toEqual([]);
      expect(html).toContain('<p>Body</p>');
    }
  });

  it('keeps a malformed cid: reference inert instead of throwing', () => {
    const { html } = prepare('<img src="cid:%E0%A4%A" alt="Broken"><p>Body</p>');
    expect(html).toContain('alt="Broken"');
    expect(html).toContain('<p>Body</p>');
  });

  it('makes light-scheme rules always apply, so a dark-by-default email shows its light variant', () => {
    const { html } = prepare('<style>@media (prefers-color-scheme: light){.x{color:#000}}</style><p class="x">x</p>');
    expect(html).not.toMatch(/prefers-color-scheme\s*:\s*light/);
    expect(html).toMatch(/@media \(?min-width:0(px)?\)?/);
  });
});
