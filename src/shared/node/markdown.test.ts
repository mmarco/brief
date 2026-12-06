import { describe, it, expect } from 'vitest';
import { toMarkdown, normalizeMarkdown, previewFromMarkdown, stripTagsFallback } from './markdown';

const html = (input: string): string => toMarkdown(input, { format: 'html' });
const text = (input: string): string => toMarkdown(input, { format: 'text' });

/**
 * The XSS-adjacent contract: no PARSEABLE markup may survive into body_md.
 *
 * The invariant is about tag-ness, not about characters. Dangerous markup is
 * neutralized by escaping its angle brackets (`<script>` -> `&lt;script&gt;`),
 * NOT by deleting it — this corpus is a software person's notes and mail, and
 * deleting matched tags silently ate legitimate content:
 *
 *   "put the <script> tag before </body>"  ->  "put the  tag before </body>"
 *
 * So these assertions check that nothing can still be read as a tag, while
 * `toMarkdown — preserves technical prose` below checks the text survived.
 * Asserting on the mere presence of the substring "onerror=" would be testing
 * the wrong thing: as escaped text it is inert.
 */
const NO_SCRIPT = /<\s*script/i;
const NO_IFRAME = /<\s*iframe/i;
/** An event handler is only dangerous inside an unescaped tag. */
const NO_LIVE_EVENT_HANDLER = /<[^<>]*\son[a-z]+\s*=[^<>]*>/i;

function expectNoLiveMarkup(out: string): void {
  expect(out).not.toMatch(NO_SCRIPT);
  expect(out).not.toMatch(NO_IFRAME);
  expect(out).not.toMatch(NO_LIVE_EVENT_HANDLER);
  expect(out).not.toMatch(/<\s*(?:object|embed|svg|style|noscript)\b/i);
}

describe('toMarkdown — basic HTML', () => {
  it('converts headings', () => {
    expect(html('<h1>Title</h1><h2>Sub</h2>')).toBe('# Title\n\n## Sub');
  });

  it('converts links', () => {
    expect(html('<p>See <a href="https://example.com">the docs</a>.</p>')).toBe('See [the docs](https://example.com).');
  });

  it('converts bold and italic', () => {
    expect(html('<p><strong>bold</strong> and <em>italic</em></p>')).toBe('**bold** and _italic_');
  });

  it('converts unordered lists', () => {
    const out = html('<ul><li>alpha</li><li>beta</li></ul>');
    expect(out).toBe('- alpha\n- beta');
  });

  it('converts ordered lists', () => {
    const out = html('<ol><li>first</li><li>second</li></ol>');
    expect(out).toContain('1.');
    expect(out).toContain('first');
    expect(out).toContain('second');
  });

  it('converts nested lists without breaking indentation', () => {
    const out = html('<ul><li>parent<ul><li>child</li></ul></li></ul>');
    expect(out).toContain('- parent');
    // The child stays indented under the parent.
    expect(out).toMatch(/\n\s+- child/);
  });

  it('converts blockquotes', () => {
    expect(html('<blockquote><p>quoted</p></blockquote>')).toBe('> quoted');
  });

  it('converts fenced code blocks and inline code', () => {
    const out = html('<pre><code>const a = 1;</code></pre><p>use <code>a</code></p>');
    expect(out).toContain('```\nconst a = 1;\n```');
    expect(out).toContain('use `a`');
  });

  it('converts horizontal rules and line breaks', () => {
    expect(html('<p>a<br>b</p><hr><p>c</p>')).toBe('a\nb\n\n---\n\nc');
  });

  it('preserves table cell content (layout tables flatten to prose)', () => {
    const out = html('<table><tr><th>Name</th><th>Total</th></tr><tr><td>Ada</td><td>42</td></tr></table>');
    for (const cell of ['Name', 'Total', 'Ada', '42']) {
      expect(out).toContain(cell);
    }
    expect(out).not.toContain('<table');
    expect(out).not.toContain('<td');
  });

  it('keeps image alt text', () => {
    expect(html('<img src="https://example.com/a.png" alt="A chart">')).toBe('![A chart](https://example.com/a.png)');
  });
});

describe('toMarkdown — non-content elements are removed', () => {
  it('drops script text content', () => {
    const out = html('<p>hello</p><script>alert(1)</script>');
    expect(out).toBe('hello');
    expect(out).not.toContain('alert');
  });

  it('drops style text content', () => {
    const out = html('<style>.promo{color:red}</style><p>hello</p>');
    expect(out).toBe('hello');
    expect(out).not.toContain('color:red');
  });

  it('drops noscript, iframe, object and template content', () => {
    const out = html(
      '<noscript>NOSCRIPT</noscript><iframe src="https://e.example">IFRAME</iframe>' +
        '<object>OBJECT</object><template>TEMPLATE</template><p>body</p>',
    );
    expect(out).toBe('body');
    for (const leak of ['NOSCRIPT', 'IFRAME', 'OBJECT', 'TEMPLATE']) {
      expect(out).not.toContain(leak);
    }
  });

  it('drops embed (a void element, so only the tag itself exists)', () => {
    const out = html('<embed src="https://evil.example/x.swf" type="application/x-shockwave-flash"><p>body</p>');
    expect(out).toBe('body');
    expect(out).not.toContain('evil.example');
  });

  it('drops head, meta, link and title', () => {
    const out = html(
      '<html><head><title>Newsletter #42</title><meta name="viewport" content="x">' +
        '<link rel="stylesheet" href="a.css"></head><body><p>body</p></body></html>',
    );
    expect(out).toBe('body');
    expect(out).not.toContain('Newsletter');
  });

  it('drops svg, including script nested inside it', () => {
    const out = html('<svg><script>alert(1)</script><text>LOGO</text></svg><p>after</p>');
    expect(out).toBe('after');
    expect(out).not.toContain('alert');
  });

  it('is case-insensitive about tag names', () => {
    expect(html('<P>hi</P><SCRIPT>alert(1)</SCRIPT>')).toBe('hi');
  });
});

describe('toMarkdown — XSS-adjacent contract', () => {
  const ADVERSARIAL: readonly string[] = [
    '<script>alert(1)</script>',
    '<p>ok</p><script src="https://evil.example/x.js"></script>',
    '<img src=x onerror="alert(1)">',
    '<img src="x" onerror=alert(1)>',
    '<iframe src="https://evil.example"></iframe>',
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"><circle r="1"/></svg>',
    '<body onload="alert(1)">text</body>',
    '<div onmouseover="alert(1)">hover me</div>',
    '<a href="javascript:alert(1)">click</a>',
    '<a href="JaVaScRiPt:alert(1)">click</a>',
    '<noscript><img src=x onerror=alert(1)></noscript>',
    '<style>body{background:url("javascript:alert(1)")}</style>',
    '<template><script>alert(1)</script></template>',
    '<SCRIPT>alert(1)</SCRIPT>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    // Entity-encoded markup: turndown decodes it and would otherwise emit
    // raw-looking `<script>` / `onerror=` as literal text.
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;',
    '&lt;iframe src=&quot;https://evil.example&quot;&gt;&lt;/iframe&gt;',
    '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
  ];

  for (const input of ADVERSARIAL) {
    it(`never emits live markup for: ${input.slice(0, 48)}`, () => {
      const out = html(input);
      expect(typeof out).toBe('string');
      expectNoLiveMarkup(out);
    });
  }

  it('applies the same contract in text mode (pasted markup in a message)', () => {
    const out = text('check this <img src=x onerror="alert(1)"> out');
    expectNoLiveMarkup(out);
  });

  it('degrades a javascript: link to its text', () => {
    expect(html('<a href="javascript:alert(1)">click me</a>')).toBe('click me');
  });

  it('degrades a data: image to its alt text', () => {
    expect(html('<img src="data:text/html;base64,PHNjcmlwdD4=" alt="logo">')).toBe('logo');
  });

  /**
   * UNSAFE_URL lists five schemes; only `javascript:` and `data:` had tests,
   * so three quarters of the rule was unpinned. `vbscript:` is executable in
   * the same way, and `file:`/`blob:` in a link that reaches an editor or a
   * future markdown renderer point at local bytes.
   */
  it.each([
    ['vbscript:msgbox(1)', 'vbscript'],
    ['file:///etc/passwd', 'file'],
    ['blob:https://x.example/abcd', 'blob'],
    // The scheme is tested with the invisible characters stripped first, so
    // padding inside it does not smuggle it past the rule.
    ['java\u0000script:alert(1)', 'nul-padded javascript'],
  ])('degrades a %s link to its text (%s)', (href) => {
    const out = html(`<a href="${href}">click me</a>`);
    expect(out).toBe('click me');
    expect(out).not.toContain(':');
  });

  it.each(['vbscript:x', 'file:///etc/passwd', 'blob:https://x.example/a'])(
    'degrades a %s image to its alt text',
    (src) => {
      expect(html(`<img src="${src}" alt="logo">`)).toBe('logo');
    },
  );

  it('keeps ordinary https links and images intact', () => {
    expect(html('<a href="https://example.com/x?a=1&amp;b=2">ok</a>')).toBe('[ok](https://example.com/x?a=1&b=2)');
  });

  it('does not mangle prose that merely contains angle brackets', () => {
    expect(html('<p>if x &lt; y and y &gt; z then a &lt;-&gt; b</p>')).toBe('if x < y and y > z then a <-> b');
    expect(text('if x < y and y > z')).toBe('if x < y and y > z');
  });
});

describe('toMarkdown — real-world email shapes', () => {
  it('flattens nested layout tables to readable prose', () => {
    const out = html(
      '<table cellpadding="0" cellspacing="0" width="600"><tbody><tr><td align="center">' +
        '<table width="100%"><tbody><tr><td style="font-family:Helvetica;font-size:14px">' +
        '<h1 style="margin:0">Your weekly update</h1>' +
        '<p style="color:#333">Hi <strong>Ada</strong>, here is what happened.</p>' +
        '<a href="https://example.com/read" style="color:#06c">Read more</a>' +
        '</td></tr></tbody></table></td></tr></tbody></table>',
    );
    expect(out).toContain('# Your weekly update');
    expect(out).toContain('Hi **Ada**, here is what happened.');
    expect(out).toContain('[Read more](https://example.com/read)');
    expect(out).not.toContain('font-family');
    expect(out).not.toContain('style=');
  });

  it('strips a 1x1 tracking pixel but keeps real images', () => {
    const out = html(
      '<p>Deal inside</p>' +
        '<img src="https://track.example/open?id=abc123" width="1" height="1" alt="">' +
        '<img src="https://cdn.example/hero.png" width="600" alt="Hero">',
    );
    expect(out).not.toContain('track.example');
    expect(out).toContain('![Hero](https://cdn.example/hero.png)');
  });

  it('strips a pixel sized only via inline style', () => {
    const out = html('<p>x</p><img src="https://track.example/p.gif" style="width:1px;height:1px">');
    expect(out).not.toContain('track.example');
    expect(out).toBe('x');
  });

  it('decodes HTML entities and turns &nbsp; into ordinary spaces', () => {
    const out = html('<p>Tom&nbsp;&amp;&nbsp;Jerry &mdash; 50&#37; off &quot;today&quot;</p>');
    expect(out).toContain('Tom & Jerry');
    expect(out).toContain('50% off "today"');
    expect(out).not.toContain('\u00A0');
    expect(out).not.toContain('&nbsp;');
    expect(out).not.toContain('&amp;');
  });

  it('handles a full multipart-ish marketing body without leaking markup', () => {
    const body =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Promo</title>' +
      '<style>.btn{background:#f00}</style></head><body style="margin:0">' +
      '<table role="presentation"><tr><td>' +
      '<p>Hi&nbsp;there,&#173;&#847; your\u200C\u200B order shipped.</p>' +
      '<ul><li>Item&nbsp;one</li><li>Item two</li></ul>' +
      '<a class="btn" href="https://example.com/track">Track it</a>' +
      '<img src="https://px.example/o.gif" width="1" height="1">' +
      '</td></tr></table>' +
      '<script>track("open")</script></body></html>';
    const out = html(body);
    expectNoLiveMarkup(out);
    expect(out).toContain('Hi there, your order shipped.');
    expect(out).toContain('- Item one');
    expect(out).toContain('[Track it](https://example.com/track)');
    expect(out).not.toContain('Promo');
    expect(out).not.toContain('px.example');
    expect(out).not.toContain('track("open")');
  });
});

describe('toMarkdown — invisible character normalization', () => {
  it('strips U+FFFC (object replacement character)', () => {
    expect(html('<p>before\uFFFCafter</p>')).toBe('beforeafter');
    expect(text('before\uFFFCafter')).toBe('beforeafter');
  });

  it('strips soft hyphens and zero-width padding', () => {
    expect(text('Un\u00ADbe\u00ADliev\u00ADable')).toBe('Unbelievable');
    expect(text('a\u200B\u200C\uFEFFb')).toBe('ab');
  });

  it('collapses the U+034F padding runs marketing mail pads snippets with', () => {
    const padded = 'Big Sale\u034F \u034F \u034F \u034F \u034F \u034F today';
    expect(text(padded)).toBe('Big Sale today');
  });

  it('collapses &#173;/&#847; padding delivered as entities', () => {
    const out = html('<p>Sale&#173;&#847; &#173;&#847; &#173;&#847; now</p>');
    expect(out).toBe('Sale now');
  });

  it('strips control characters but keeps tabs and newlines', () => {
    expect(text('a\u0000b\u0007c')).toBe('abc');
    expect(text('col1\tcol2\nrow2')).toBe('col1\tcol2\nrow2');
  });

  it('preserves emoji, including ZWJ sequences and variation selectors', () => {
    expect(text('family \u{1F468}\u200D\u{1F469}\u200D\u{1F467} heart ❤️')).toBe(
      'family \u{1F468}\u200D\u{1F469}\u200D\u{1F467} heart ❤️',
    );
  });

  it('normalizes CRLF, trims trailing whitespace, and caps blank lines at one', () => {
    expect(text('a   \r\n\r\n\r\n\r\nb   ')).toBe('a\n\nb');
  });

  it('collapses long mid-line space runs but keeps leading indentation', () => {
    expect(text('word          word')).toBe('word word');
    expect(text('text\n    indented code')).toBe('text\n    indented code');
  });

  it('keeps the conventional double space after a period', () => {
    expect(text('One sentence.  Another sentence.')).toBe('One sentence.  Another sentence.');
  });
});

describe('toMarkdown — plain-text passthrough', () => {
  it('does not Markdown-escape ordinary prose', () => {
    const prose = '5 * 3 = 15, _emphasis_ is not markup, # 1 fan, a_b_c';
    expect(text(prose)).toBe(prose);
  });

  it('leaves a multi-line note untouched apart from trimming', () => {
    const note = 'Shopping list\n- milk\n- eggs\n\nCall Ada about Q3.';
    expect(text(note)).toBe(note);
  });

  it('does not treat text-mode input as HTML', () => {
    expect(text('a < b and 3 > 2')).toBe('a < b and 3 > 2');
  });

  it('is idempotent — normalizing already-normalized output changes nothing', () => {
    const once = html('<h1>T</h1><p>Hi&nbsp;there\uFFFC</p>');
    expect(text(once)).toBe(once);
    expect(normalizeMarkdown(once)).toBe(once);
  });
});

describe('toMarkdown — defensive behavior', () => {
  it('returns a string for an empty input', () => {
    expect(html('')).toBe('');
    expect(text('')).toBe('');
  });

  it('returns a string for whitespace-only input', () => {
    expect(html('   \n\t  ')).toBe('');
    expect(text('   \n\t  ')).toBe('');
    expect(html('<p>  </p><div>\n</div>')).toBe('');
  });

  it('survives null-ish input without throwing', () => {
    // Connectors hand us whatever the source column held; a NULL body
    // arrives as null/undefined at runtime despite the `string` type.
    const asString = (value: unknown): string => value as string;
    expect(toMarkdown(asString(null), { format: 'html' })).toBe('');
    expect(toMarkdown(asString(undefined), { format: 'html' })).toBe('');
    expect(toMarkdown(asString(undefined), { format: 'text' })).toBe('');
    expect(toMarkdown(asString(42), { format: 'html' })).toBe('');
    expect(toMarkdown(asString({}), { format: 'text' })).toBe('');
  });

  it('survives malformed and unclosed markup', () => {
    const cases = [
      '<p>unclosed <b>bold <i>italic</p><div>next',
      '<<<>>>',
      '<p',
      '</p></div></span>',
      '<a href=>text</a>',
      '<div><span>deep</div></span>',
      '<!-- just a comment -->',
      '<![CDATA[raw]]>',
      '<p>text with < stray bracket</p>',
    ];
    for (const input of cases) {
      const out = html(input);
      expect(typeof out).toBe('string');
      expectNoLiveMarkup(out);
    }
  });

  it('handles a >130k-character body (largest real note on record: 133,959)', () => {
    const paragraph =
      '<table><tr><td><p style="color:#333">Hello <b>world</b>&nbsp;&#173; ' +
      '<a href="https://example.com/a?b=1&amp;c=2">link</a></p></td></tr></table>';
    const big = paragraph.repeat(1200);
    expect(big.length).toBeGreaterThan(130_000);

    const started = Date.now();
    const out = html(big);
    const elapsed = Date.now() - started;

    expect(typeof out).toBe('string');
    expect(out.length).toBeGreaterThan(0);
    expectNoLiveMarkup(out);
    // Generous ceiling — backfill converts a whole mailbox.
    expect(elapsed).toBeLessThan(10_000);
  });

  it('handles deeply nested markup', () => {
    const deep = '<div>'.repeat(400) + 'bottom' + '</div>'.repeat(400);
    expect(html(deep)).toContain('bottom');
  });

  it('reuses one TurndownService — repeated calls stay consistent and fast', () => {
    const input = '<h1>T</h1><ul><li>a</li></ul><p><b>b</b></p>';
    const first = html(input);
    const started = Date.now();
    for (let i = 0; i < 500; i += 1) {
      expect(html(input)).toBe(first);
    }
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('toMarkdown — conversion failure fallback', () => {
  const boom = (): string => {
    throw new Error('turndown exploded');
  };

  it('falls back to tag-stripped text instead of propagating a throw', () => {
    const out = toMarkdown('<p>hello <b>world</b></p>', { format: 'html' }, { convertHtml: boom });
    expect(out).toBe('hello world');
  });

  it('still removes active content on the fallback path', () => {
    const out = toMarkdown(
      '<p>keep</p><script>alert(1)</script><style>.a{b:c}</style>' +
        '<img src=x onerror="alert(1)"><iframe src="https://evil.example"></iframe>',
      { format: 'html' },
      { convertHtml: boom },
    );
    expectNoLiveMarkup(out);
    expect(out).toContain('keep');
    expect(out).not.toContain('alert(1)');
    expect(out).not.toContain('.a{b:c}');
  });

  it('decodes entities on the fallback path without re-introducing markup', () => {
    const out = toMarkdown(
      '<p>Tom&nbsp;&amp;&nbsp;Jerry &lt;script&gt;alert(1)&lt;/script&gt;</p>',
      { format: 'html' },
      { convertHtml: boom },
    );
    expect(out).toContain('Tom & Jerry');
    expectNoLiveMarkup(out);
  });

  it('preserves block structure as newlines on the fallback path', () => {
    const out = toMarkdown('<p>one</p><p>two</p><br><div>three</div>', { format: 'html' }, { convertHtml: boom });
    const lines = out
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    expect(lines).toEqual(['one', 'two', 'three']);
  });

  it('normalizes invisible characters on the fallback path too', () => {
    const out = toMarkdown('<p>a\uFFFCb\u00ADc</p>', { format: 'html' }, { convertHtml: boom });
    expect(out).toBe('abc');
  });

  it('falls back when the converter returns a non-string', () => {
    const bad = (): string => undefined as unknown as string;
    expect(toMarkdown('<p>hi</p>', { format: 'html' }, { convertHtml: bad })).toBe('hi');
  });

  it('returns a string even if the fallback itself cannot run', () => {
    // `stripTagsFallback` operates on the original input; a hostile
    // String subclass is the only way to break it, so assert the outer
    // guarantee instead: a throw never escapes.
    const exploding = {
      toString: boom,
      replace: boom,
      length: 5,
    } as unknown as string;
    expect(() => toMarkdown(exploding, { format: 'html' }, { convertHtml: boom })).not.toThrow();
  });
});

describe('normalizeMarkdown', () => {
  it('is exported for reuse and is idempotent', () => {
    const messy = 'a\u00A0b\uFFFC   c   \n\n\n\nd\r\n';
    const once = normalizeMarkdown(messy);
    expect(once).toBe('a b c\n\nd');
    expect(normalizeMarkdown(once)).toBe(once);
  });
});

/**
 * The other half of the defang contract.
 *
 * Brief indexes a software person's notes and mail. Tag names are ordinary
 * subject matter there, and an earlier version of the defang pass deleted
 * every match, which silently destroyed exactly the content this user most
 * wants to search. These tests exist so that never comes back.
 */
describe('toMarkdown — preserves technical prose', () => {
  it('keeps a tag name mentioned in a plain-text note', () => {
    const out = text('Remember: put the <script> tag before </body>');
    expect(out).toContain('script');
    expect(out).toContain('body');
    // Neutralized, not deleted.
    expect(out).not.toMatch(/<\s*script/i);
  });

  it('keeps a fenced code sample intact', () => {
    const out = text('```html\n<script src="app.js"></script>\n```');
    expect(out).toContain('app.js');
    expect(out).toContain('script');
    expect(out).not.toMatch(/<\s*script/i);
  });

  it('keeps an inline code sample from an HTML email', () => {
    const out = html('<p>Use <code>&lt;iframe&gt;</code> for embeds</p>');
    expect(out).toContain('iframe');
    expect(out).toContain('embeds');
    expect(out).not.toMatch(/<\s*iframe/i);
  });

  it('leaves non-dangerous tag mentions completely alone', () => {
    expect(text('The <div> element is a block container')).toBe('The <div> element is a block container');
  });

  it('leaves comparison operators completely alone', () => {
    expect(text('if x < y and y > z then run')).toBe('if x < y and y > z then run');
    expect(text('a <-> b, p <= q')).toBe('a <-> b, p <= q');
  });

  it('keeps the body text of a real xss attempt, minus its tag-ness', () => {
    // The payload is inert once escaped, but the surrounding prose is the
    // part a user would actually be searching for.
    const out = html('<p>invoice attached</p><script>alert(1)</script>');
    expect(out).toContain('invoice attached');
    expect(out).not.toMatch(/<\s*script/i);
  });
});

/**
 * Regressions from the pre-landing review (2026-09-12). Both are reachable by
 * anyone who can send the user an email, so both are locked down here.
 */
describe('toMarkdown — adversarial input', () => {
  const text = (s: string): string => toMarkdown(s, { format: 'text' });
  const ZWSP = String.fromCharCode(0x200b);
  const SHY = String.fromCharCode(0xad);
  const CTRL = String.fromCharCode(1);

  it('an invisible character inside a tag name does not survive the defang', () => {
    // The bug: defang ran BEFORE invisibles were stripped, so `<scr​ipt>`
    // matched no pattern and the strip then reassembled a working `<script>`.
    for (const sep of [ZWSP, SHY]) {
      const out = text(`<scr${sep}ipt>alert(1)</scr${sep}ipt>`);
      expect(out).not.toMatch(/<\s*script/i);
      expect(out).toContain('&lt;script&gt;');
    }
  });

  it('an invisible character inside an event handler does not survive', () => {
    // Defanging ESCAPES rather than deletes (deleting ate real code samples
    // out of notes), so `onerror=` remains as inert text — what must not
    // remain is a parseable tag around it.
    const out = text(`<img src=x on${ZWSP}error=alert(1)>`);
    expect(out).not.toMatch(/<\s*img/i);
    expect(out).toContain('&lt;img');
  });

  it('a control character inside a javascript: scheme does not survive', () => {
    const out = text(`<a href="java${CTRL}script:alert(1)">x</a>`);
    expect(out).not.toMatch(/<\s*a\s/i);
    expect(out).toContain('&lt;a ');
  });

  it('unterminated tags do not blow up in quadratic time', () => {
    // The bug: `[^>]*` scanned to end-of-input at every `<`, so 64 KB of
    // `<a` took ~2.9s per pattern pass and defang runs each to a fixed
    // point. 1 MB was minutes of wedged backfill worker per email.
    const hostile = '<a'.repeat(500_000); // 1 MB, no '>' anywhere
    const started = Date.now();
    text(hostile);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('caps a body that exceeds the ceiling instead of converting it whole', () => {
    const out = text('x'.repeat(4_200_000));
    expect(out.length).toBeLessThan(4_100_000);
    expect(out).toContain('[Brief: body truncated');
  });
});

describe('previewFromMarkdown', () => {
  it('strips markdown syntax but keeps every word', () => {
    const md = '# Q3 launch sync\n\nCan we move it to **Thursday**?\n\n- Design review runs long\n- Priya is out';
    expect(previewFromMarkdown(md)).toBe(
      'Q3 launch sync Can we move it to Thursday? Design review runs long Priya is out',
    );
  });

  it('keeps a link label and drops its URL', () => {
    // The label is the readable part; a raw URL in a one-line preview is
    // noise that crowds out the sentence.
    expect(previewFromMarkdown('See [the contract](https://example.com/a/b?c=d) for terms')).toBe(
      'See the contract for terms',
    );
  });

  it('drops images entirely — an alt-less image contributes nothing readable', () => {
    expect(previewFromMarkdown('![](cid:logo.png)Hello there')).toBe('Hello there');
  });

  it('keeps the code inside a fence and drops the fence markers', () => {
    expect(previewFromMarkdown('Run this:\n```bash\nnpm run dev\n```\nthen reload')).toBe(
      'Run this: npm run dev then reload',
    );
  });

  it('flattens blockquotes, headings and table pipes to their text', () => {
    expect(previewFromMarkdown('> quoted reply\n\n## Heading\n\n| a | b |')).toBe('quoted reply Heading a b');
  });

  it('truncates at a word boundary near the cap', () => {
    const md = 'word '.repeat(100).trim();
    const out = previewFromMarkdown(md, 40);
    expect(out.length).toBeLessThanOrEqual(40);
    // Never a half-word: cutting mid-token reads as corruption, not elision.
    expect(out.endsWith('word')).toBe(true);
  });

  it('hard-cuts a single unbroken token that has no word boundary', () => {
    // A 300-char URL or base64 blob has no space to fall back to, so the
    // boundary rule must not silently return an empty string.
    const out = previewFromMarkdown('x'.repeat(300), 40);
    expect(out).toHaveLength(40);
  });

  it('returns an empty string for a body that is pure decoration', () => {
    // Feeds the caller's "nothing renderable came out" branch.
    expect(previewFromMarkdown('---\n\n***\n')).toBe('');
  });
});

describe('previewFromMarkdown — the two bugs the /ship review caught', () => {
  it('stays linear on a bracket flood (ReDoS regression)', () => {
    // The link/image regexes used [^\]]* for the label. A run of '[' with no
    // ']' makes every '[' a match start whose scan runs to end of input:
    // measured 16KB=404ms, 64KB=6,337ms, 256KB=99,763ms — clean O(n^2), and
    // clampBody allows 4,000,000 chars, extrapolating to hours for ONE
    // message. Reachable with no HTML at all: a text/plain mail body lands in
    // body_md verbatim. This is the same bug class already fixed once in this
    // file (DANGEROUS_MARKUP's [^>] -> [^<>]); excluding '[' from the label
    // class makes each scan stop at the next match start instead.
    const body = 'Hi Marco, see the notes below.\n\n' + '['.repeat(256 * 1024);
    const t0 = performance.now();
    previewFromMarkdown(body);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('stays linear on an escaped-bracket flood (the HTML path is worse)', () => {
    // Turndown escapes '[' to '\[', which doubles the length while preserving
    // every match start.
    const t0 = performance.now();
    previewFromMarkdown('\\['.repeat(128 * 1024));
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('does not leak turndown backslash escapes into the preview', () => {
    // Composes the REAL pipeline. The four upsert tests all used bodies with
    // no escapable characters, so the suite was green while every address
    // containing an underscore rendered corrupted.
    const md = toMarkdown('<p>Ping me at foo_bar_baz@example.com about the 2*3 rollout</p>', {
      format: 'html',
    });
    expect(md).toContain('\\_'); // turndown really did escape it
    expect(previewFromMarkdown(md)).toBe('Ping me at foo_bar_baz@example.com about the 2*3 rollout');
  });

  it('keeps a literal underscore in a plain-text body untouched', () => {
    // bodyFormat 'text' never goes through turndown, so there is no escape to
    // strip and AWS_ACCESS_KEY_ID must survive intact.
    expect(previewFromMarkdown('Read the AWS_ACCESS_KEY_ID doc')).toBe('Read the AWS_ACCESS_KEY_ID doc');
  });
});

describe('previewFromMarkdown — literal characters in prose survive', () => {
  // The blanket metacharacter strip this replaced deleted these outright.
  it.each([
    ['Read the AWS_ACCESS_KEY_ID doc', 'Read the AWS_ACCESS_KEY_ID doc'],
    ['open __init__.py first', 'open __init__.py first'],
    ['the file is report_2026_final.pdf', 'the file is report_2026_final.pdf'],
    ['use 2*3 not 2^3', 'use 2*3 not 2^3'],
    ['a~b is not strikethrough', 'a~b is not strikethrough'],
  ])('keeps %j intact', (input, expected) => {
    expect(previewFromMarkdown(input)).toBe(expected);
  });

  it.each([
    ['**bold** text', 'bold text'],
    ['*emphasis* here', 'emphasis here'],
    ['`code span` inline', 'code span inline'],
    ['~~struck~~ out', 'struck out'],
    ['_lone emphasis_ word', 'lone emphasis word'],
  ])('still flattens real markup %j', (input, expected) => {
    expect(previewFromMarkdown(input)).toBe(expected);
  });
});

describe('stripTagsFallback — the ReDoS the specialists missed', () => {
  it('scans a tag flood linearly', () => {
    // This function runs only on input that already broke turndown, so a
    // sender picks when it runs. Its three tag scans used `[^>]`, the
    // quadratic form this file's own DANGEROUS_MARKUP comment documents
    // having fixed: measured 191ms at 16KB, 3,051ms at 64KB and 48,869ms at
    // 256KB, against 0.1/0.3/1.1ms for `[^<>]`. With clampBody's 4,000,000
    // ceiling that was hours of wedged backfill worker for one message.
    for (const kb of [16, 64, 256]) {
      const t0 = performance.now();
      stripTagsFallback('<a'.repeat((kb * 1024) / 2));
      expect(performance.now() - t0).toBeLessThan(250);
    }
  });

  it('still strips tags and neutralizes active content', () => {
    expect(stripTagsFallback('<p>hello <b>there</b></p>')).toContain('hello there');
    expect(stripTagsFallback('<script>alert(1)</script>keep')).not.toContain('alert(1)');
    // Entity-encoded markup is decoded, then defanged — never left live.
    expect(stripTagsFallback('&lt;script&gt;alert(1)&lt;/script&gt;')).not.toMatch(/<script>/i);
  });
});

describe('previewFromMarkdown — the unescape must not re-form syntax', () => {
  it('does not hand back a markdown link that was escaped in the source', () => {
    // The unescape runs after the link strip, so an escaped link survived the
    // flattener as live markdown syntax — including a javascript: URL, in a
    // field the rest of the pipeline works to keep flat.
    // A URL containing its own parens is ambiguous in real markdown too, so
    // assert the properties that matter rather than an exact string: the link
    // syntax is gone and the scheme does not survive as a clickable-looking
    // token.
    const out = previewFromMarkdown('text \\[label\\]\\(javascript:alert(1)\\) end');
    expect(out).toContain('label');
    expect(out).not.toContain('](');
    expect(out).not.toContain('javascript:');
    // The unambiguous case flattens exactly.
    expect(previewFromMarkdown('call me at \\[555\\]\\(tel:+1\\)')).toBe('call me at 555');
  });

  it('cannot rebuild markup the defanger removed', () => {
    // The defanger emits entities; this only unescapes backslashes. Pinning
    // the boundary so a future change to either one has to face it.
    expect(previewFromMarkdown('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe("format 'markdown' (an Obsidian note)", () => {
  const md = (input: string): string => toMarkdown(input, { format: 'markdown' });
  it('removes the leading properties block and comments outside code', () => {
    expect(
      md('---\ndate: 2024-03-12\ntags: [a]\n---\n# Plan\n\nKeep %%private reminder%% this\n\n%%\nmulti\nline\n%%\nEnd'),
    ).toBe('# Plan\n\nKeep  this\n\nEnd');
    expect(md('Intro\n---\nnot: properties\n---')).toBe('Intro\n---\nnot: properties\n---');
  });
  it('keeps comment syntax inside code, and plugin syntax as text', () => {
    const fenced = '```\n%% literal %%\n```\n\n`%%inline%%`\n\ndate:: 2024-03-12 [[Link]] ![[a.png]]';
    expect(md(fenced)).toBe(fenced);
  });
  it('never changes its input, and leaves no live markup, even across a removed comment', () => {
    const raw = '---\na: 1\n---\n<scr%%x%%ipt>alert(1)</script> %%<img src=x onerror=alert(1)>%%';
    const copy = `${raw}`;
    const out = md(raw);
    expect(raw).toBe(copy);
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/<img/i);
  });
  it('bounds a pathological note', () => {
    const start = performance.now();
    md('%%`'.repeat(90_000));
    md('---\n'.repeat(60_000));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

/**
 * Hidden content (native-email-rendering D10). Senders hide preheaders, spacers, dark-mode copies and mobile-only
 * copies with inline styles; none of that is the message. `font-size:0` cells and `mso-hide:all` (Outlook-only) hold
 * visible content and stay. Shapes reduced from real mail (KeyBank, Amazon, Wayfair, Business Insider).
 */
describe('toMarkdown — hidden content', () => {
  it('drops a display:none preheader', () => {
    const out = html(
      '<div style="display:none;white-space:nowrap;font:15px courier;line-height:0;"> Â  Â  Â  </div>' +
        '<div style="display:none;max-height:0px;overflow:hidden;">Fraud Prevention 101. Know the red flags.</div>' +
        '<p>Marco, your statement is now online.</p>',
    );
    expect(out).not.toContain('Â');
    expect(out).not.toContain('Fraud Prevention 101');
    expect(out).toContain('Marco, your statement is now online.');
  });

  it('keeps font-size:0 layout cells', () => {
    const out = html(
      '<table><tr><td style="font-size:0px;line-height:0px"><div style="display:inline-block;font-size:14px">' +
        '<p>Delivered today</p><p>Order # 112-4218551-0938651</p></div></td></tr></table>',
    );
    expect(out).toContain('Delivered today');
    expect(out).toContain('Order #');
  });

  it('keeps mso-hide:all content', () => {
    expect(html('<div style="mso-hide: all;"><p>Unsubscribe from these emails</p></div>')).toContain(
      'Unsubscribe from these emails',
    );
  });

  it('drops max-height:0 overflow:hidden copies', () => {
    const out = html(
      '<p>Shop the sale</p><div class="u-MobileShow" style="max-height:0;overflow:hidden;mso-hide:all">Get the app</div>',
    );
    expect(out).toContain('Shop the sale');
    expect(out).not.toContain('Get the app');
  });

  it('keeps a max-height:0 element that does not hide its overflow', () => {
    expect(html('<div style="max-height:0">Visible overflow text</div>')).toContain('Visible overflow text');
  });

  it('drops [hidden] and visibility:hidden', () => {
    const out = html('<p hidden>Secret one</p><span style="visibility: hidden">Secret two</span><p>Shown</p>');
    expect(out).not.toContain('Secret one');
    expect(out).not.toContain('Secret two');
    expect(out).toContain('Shown');
  });

  it('keeps the visible copy of a desk_none duplicate', () => {
    const out = html(
      '<table><tr><td><a href="https://www.key.com/fraud">Get Fraud Prevention Tips</a></td></tr>' +
        '<tr><td class="desk_none" style="display: none;"><a href="https://www.key.com/fraud">Get Fraud Prevention Tips</a></td></tr></table>',
    );
    expect(out.match(/Get Fraud Prevention Tips/g)).toHaveLength(1);
  });

  it('drops a hidden dark-mode logo copy and keeps the light one', () => {
    const out = html(
      '<img alt="Amazon logo" src="https://m.media-amazon.com/light.png" height="36">' +
        '<img class="dark-img" alt="Amazon dark logo" src="https://m.media-amazon.com/dark.png" style="display:none">',
    );
    expect(out).toContain('Amazon logo');
    expect(out).not.toContain('Amazon dark logo');
  });
});
