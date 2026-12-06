import { describe, expect, it } from 'vitest';
import { normalizeAppleMailGeneratedWrapper } from './appleMailRichText';

const BODY_STYLE = 'overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;';
const QUOTE_STYLE = 'border-left-style: none; color: inherit; padding: inherit; margin: inherit;';

const observed = (authored: string): string =>
  `<html aria-label="message body"><head></head><body dir="auto" style="${BODY_STYLE}">` +
  '<div class="Apple-Mail-URLShareUserContentTopClass"><br></div>' +
  '<div class="Apple-Mail-URLShareWrapperClass" style="position: relative !important;">' +
  `<blockquote type="cite" style="${QUOTE_STYLE}">${authored}</blockquote>` +
  '</div></body></html>';

describe('Apple Mail generated rich-text wrapper normalization', () => {
  it('unwraps only the observed outer layer and preserves authored markup exactly', () => {
    const authored =
      '<p>Before <b>bold</b> <a href="https://example.com/">named link</a></p>\n' +
      '<blockquote type="cite"><p>Authored quotation</p></blockquote>';
    expect(normalizeAppleMailGeneratedWrapper(observed(authored))).toEqual({ kind: 'normalized', html: authored });
  });

  it('accepts whitespace and the same fixed declarations in a different order', () => {
    const input = observed('<p>Body</p>')
      .replace('<head></head>', '<head> \n </head>')
      .replace(BODY_STYLE, 'line-break: after-white-space; overflow-wrap: break-word; -webkit-nbsp-mode: space')
      .replace(QUOTE_STYLE, 'margin: inherit; padding: inherit; color: inherit; border-left-style: none')
      .replace(
        '<div class="Apple-Mail-URLShareUserContentTopClass">',
        '\n<div class="Apple-Mail-URLShareUserContentTopClass">',
      )
      .replace('<br></div>', '<br /> \n</div>');
    expect(normalizeAppleMailGeneratedWrapper(input)).toEqual({ kind: 'normalized', html: '<p>Body</p>' });
  });

  it('does not strip a second matching wrapper inside the authored body', () => {
    const nested =
      '<div class="Apple-Mail-URLShareWrapperClass" style="position: relative !important;"><blockquote type="cite" style="' +
      QUOTE_STYLE +
      '"><p>Authored</p></blockquote></div>';
    expect(normalizeAppleMailGeneratedWrapper(observed(nested))).toEqual({ kind: 'normalized', html: nested });
    expect(normalizeAppleMailGeneratedWrapper(nested)).toEqual({ kind: 'unrecognized' });
  });

  it.each([
    ['ordinary authored quote', '<blockquote type="cite"><p>Real quote</p></blockquote>'],
    ['changed label', observed('<p>x</p>').replace('message body', 'message excerpt')],
    [
      'missing spacer',
      observed('<p>x</p>').replace('<div class="Apple-Mail-URLShareUserContentTopClass"><br></div>', ''),
    ],
    ['extra spacer content', observed('<p>x</p>').replace('<br></div>', '<br><span>x</span></div>')],
    ['extra body sibling', observed('<p>x</p>').replace('</body>', '<p>Outside</p></body>')],
    ['extra wrapper sibling', observed('<p>x</p>').replace('</blockquote></div>', '</blockquote><p>Outside</p></div>')],
    ['extra generated attribute', observed('<p>x</p>').replace('<body dir="auto"', '<body id="spoof" dir="auto"')],
    ['duplicate generated attribute', observed('<p>x</p>').replace('<body dir="auto"', '<body dir="auto" dir="auto"')],
    [
      'changed wrapper style',
      observed('<p>x</p>').replace('position: relative !important;', 'position: absolute !important;'),
    ],
    ['extra neutral-looking style', observed('<p>x</p>').replace('color: inherit;', 'color: inherit; display: block;')],
    ['missing citation type', observed('<p>x</p>').replace('<blockquote type="cite"', '<blockquote')],
    ['comment', observed('<p>x</p>').replace('<head>', '<!-- spoof --><head>')],
    ['script in authored body', observed('<script>alert(1)</script>')],
    ['malformed authored tag', observed('<p><b>broken</p>')],
    ['missing closing wrapper', observed('<p>x</p>').replace('</blockquote></div>', '</blockquote>')],
  ])('rejects %s', (_name, input) => {
    expect(normalizeAppleMailGeneratedWrapper(input)).toEqual({ kind: 'unrecognized' });
  });

  it('rejects bodies above the existing character and node bounds', () => {
    expect(normalizeAppleMailGeneratedWrapper(observed('x'.repeat(1_048_576)))).toEqual({ kind: 'unrecognized' });
    expect(normalizeAppleMailGeneratedWrapper(observed('<i></i>'.repeat(50_001)))).toEqual({ kind: 'unrecognized' });
  });
});
