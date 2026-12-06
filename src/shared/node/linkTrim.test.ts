import { describe, expect, it } from 'vitest';
import { MAX_URL_CHARS, trimLinks, unwrapUrl } from './linkTrim';

/** The Safe Links example from the real profile, with its recipient stamp. */
const SAFE_LINKS =
  'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fapp.example.com%2Fchat%3Fa%3D00000000-1111-2222-3333-444444444444&data=05%7C02%7Csomeone%40example.test%7C11112222333344445555666677778888%7Caaaaaaaabbbbccccddddeeeeeeeeeeee%7C0%7C0%7C600000000000000000%7CUnknown%7CTWFpbGZsb3d8eyJFbXB0eU1hcGkiOnRydWUsIlYiOiIwLjAuMDAwMCIsIlAiOiJXaW4zMiIsIkFOIjoiTWFpbCIsIldUIjoyfQ%3D%3D%7C0%7C%7C%7C&sdata=AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHHIIIIJJJJKKK%3D&reserved=0';
const SAFE_LINKS_TARGET = 'https://app.example.com/chat?a=00000000-1111-2222-3333-444444444444';

/** A realtor.com click-tracking link: 700+ characters of JWT. */
const TRACKING = `https://e.e.mail.realtor.com/c2/1946:67b90e261a4446d4e678278e:rm202609121830/${'a'.repeat(700)}`;

describe('unwrapUrl', () => {
  it('pulls the destination out of a Safe Links wrapper', () => {
    expect(unwrapUrl(SAFE_LINKS)).toBe(SAFE_LINKS_TARGET);
  });

  it('drops the recipient and tenant identifiers the wrapper carried', () => {
    const out = unwrapUrl(SAFE_LINKS);
    expect(out).not.toContain('someone%40example.test');
    expect(out).not.toContain('example.test');
    expect(out).not.toContain('aaaaaaaabbbb');
    expect(out).not.toContain('safelinks');
  });

  it('unwraps Mimecast and Google redirect shapes', () => {
    expect(unwrapUrl('https://protect-us.mimecast.com/s/abc?u=https%3A%2F%2Fexample.com%2Fdoc')).toBe(
      'https://example.com/doc',
    );
    expect(unwrapUrl('https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fa&sa=D&usg=xyz')).toBe(
      'https://example.com/a',
    );
  });

  it('unwraps a urldefense v3 target from the path', () => {
    expect(unwrapUrl('https://urldefense.com/v3/__https://example.com/report__;!!ABC$')).toBe(
      'https://example.com/report',
    );
  });

  it('leaves a urldefense v2 URL wrapped rather than inventing a destination', () => {
    // v2 encodes its target with a custom escaping scheme; decoding it as a
    // plain parameter would produce a URL the sender never wrote.
    const v2 = 'https://urldefense.proofpoint.com/v2/url?u=https-3A__example.com_a&d=DwMFaQ&c=abc';
    expect(unwrapUrl(v2)).toBe(v2);
  });

  it('terminates on a self-referential wrapper', () => {
    const self = `https://wrap.example/?url=${encodeURIComponent('https://wrap.example/?url=https://wrap.example/')}`;
    expect(() => unwrapUrl(self)).not.toThrow();
    expect(unwrapUrl(self).length).toBeLessThanOrEqual(self.length);
  });

  it('refuses a non-http target and never resurrects an unsafe scheme', () => {
    const wrapped = `https://safe.example/?url=${encodeURIComponent('javascript:alert(1)')}`;
    expect(unwrapUrl(wrapped)).toBe(wrapped);
    expect(trimLinks(`[click](${wrapped})`)).not.toContain('javascript:');
    expect(unwrapUrl(`https://safe.example/?url=${encodeURIComponent('data:text/html,<script>')}`)).toContain(
      'safe.example',
    );
  });

  it('leaves an ordinary URL alone', () => {
    expect(unwrapUrl('https://example.com/a?b=c')).toBe('https://example.com/a?b=c');
  });
});

describe('trimLinks', () => {
  it('collapses an over-long tracking link to its words and host', () => {
    expect(trimLinks(`See [4-7 Sherborn Ct](${TRACKING}) today`)).toBe(
      'See 4-7 Sherborn Ct (e.e.mail.realtor.com) today',
    );
  });

  it('keeps a short link byte-identical', () => {
    const join = 'Join at [the meeting](https://zoom.us/j/93847562819?pwd=aBcDeFgHiJkLmNoP)';
    expect(trimLinks(join)).toBe(join);
    const doc = '[Q3 plan](https://docs.google.com/document/d/1a2b3c4d5e6f7g8h9i0j/edit#heading=h.abc123)';
    expect(trimLinks(doc)).toBe(doc);
  });

  it('unwraps inside a link and keeps the result when it is short enough', () => {
    expect(trimLinks(`[Langdock](${SAFE_LINKS})`)).toBe(`[Langdock](${SAFE_LINKS_TARGET})`);
  });

  it('collapses a bare over-long URL to its host and unwraps a bare wrapper', () => {
    expect(trimLinks(`Details: ${TRACKING} end`)).toBe('Details: e.e.mail.realtor.com end');
    expect(trimLinks(`Details: ${SAFE_LINKS} end`)).toBe(`Details: ${SAFE_LINKS_TARGET} end`);
  });

  it('handles an angle autolink', () => {
    expect(trimLinks(`<${TRACKING}>`)).toBe('e.e.mail.realtor.com');
    expect(trimLinks('<https://example.com/a>')).toBe('<https://example.com/a>');
  });

  it('uses the host alone when the label is the URL itself', () => {
    expect(trimLinks(`[${TRACKING}](${TRACKING})`)).toBe('e.e.mail.realtor.com');
  });

  it('never opens new Markdown syntax from a label', () => {
    const out = trimLinks(`[# Heading **bold**](${TRACKING})`);
    expect(out).toBe('# Heading **bold** (e.e.mail.realtor.com)');
    expect(out.split('\n')).toHaveLength(1);
  });

  it('always keeps the link text', () => {
    for (const label of ['Reset your password', 'Ver oferta', '4-7 Sherborn Ct']) {
      expect(trimLinks(`[${label}](${TRACKING})`)).toContain(label);
    }
  });

  it('collapses a banner image wrapped in a tracking link', () => {
    // The shape the real-profile run found surviving: [![alt](image)](tracking).
    const image = `https://images.example.com/${'i'.repeat(300)}.png`;
    expect(trimLinks(`[![Play now](${image})](${TRACKING})`)).toBe('Play now (e.e.mail.realtor.com)');
    expect(trimLinks(`[![](${image})](${TRACKING})`)).toBe('e.e.mail.realtor.com');
    // A short link around an image keeps the link, with the image reduced.
    expect(trimLinks(`[![Logo](${image})](https://example.com/a)`)).toBe('[Logo](https://example.com/a)');
  });

  it('replaces an over-long image address with its alt text', () => {
    const image = `https://images.example.com/${'i'.repeat(300)}.png`;
    expect(trimLinks(`![Chart of Q3](${image})`)).toBe('Chart of Q3');
    expect(trimLinks('![Chart](https://images.example.com/small.png)')).toBe(
      '![Chart](https://images.example.com/small.png)',
    );
  });

  it('collapses a link whose label spans two lines', () => {
    // A linked street address, the last shape the real-profile run surfaced.
    expect(trimLinks(`[53 Oakland St Unit 2\nMedford, MA 02155](${TRACKING})`)).toBe(
      '53 Oakland St Unit 2\nMedford, MA 02155 (e.e.mail.realtor.com)',
    );
  });

  it('never matches across a paragraph break', () => {
    const body = `[not a label]\n\nsome prose [real label](${TRACKING})`;
    expect(trimLinks(body)).toBe('[not a label]\n\nsome prose real label (e.e.mail.realtor.com)');
  });

  it('strips an over-long URL from any shape, however exotic the label', () => {
    // A linked image with a title attribute, and a label mixing an image with
    // text: both defeated shape-by-shape patterns on the real profile.
    const titled = `[![Follow us](https://cdn.example/icon.png "Follow us on TikTok")](${TRACKING})`;
    expect(trimLinks(titled)).not.toContain('realtor.com/c2');
    expect(trimLinks(titled)).toContain('Follow us');
    const mixed = `[![](https://cdn.example/check.png)\n\nCustomer support\n\n](${TRACKING})`;
    expect(trimLinks(mixed)).not.toContain('realtor.com/c2');
    expect(trimLinks(mixed)).toContain('Customer support');
  });

  it('leaves a short URL inside link syntax byte-identical', () => {
    const body = '[![Logo](https://cdn.example/logo.png "Our logo")](https://example.com/home)';
    expect(trimLinks(body)).toBe(body);
  });

  it('is idempotent', () => {
    const image = `https://images.example.com/${'i'.repeat(300)}.png`;
    const body = `[a](${TRACKING})\n\n[b](${SAFE_LINKS})\n\nbare ${TRACKING}\n\n[![Banner](${image})](${TRACKING})\n\n[keep](https://example.com/x)`;
    const once = trimLinks(body);
    expect(trimLinks(once)).toBe(once);
  });

  it('leaves text with no links untouched', () => {
    const text = 'Lunch at 1? I booked the room.\n\n- one\n- two';
    expect(trimLinks(text)).toBe(text);
    expect(trimLinks('')).toBe('');
  });

  it('collapses exactly at the limit, not below it', () => {
    const pad = (n: number) => `https://example.com/${'a'.repeat(n - 'https://example.com/'.length)}`;
    const atLimit = pad(MAX_URL_CHARS);
    expect(atLimit).toHaveLength(MAX_URL_CHARS);
    expect(trimLinks(`[x](${atLimit})`)).toBe(`[x](${atLimit})`);
    const over = pad(MAX_URL_CHARS + 1);
    expect(trimLinks(`[x](${over})`)).toBe('x (example.com)');
  });

  it('stays linear on a large hostile body', () => {
    const body = `[label](https://track.example/${'a'.repeat(5000)}) `.repeat(400);
    const started = Date.now();
    const out = trimLinks(body);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out).not.toContain('aaaa');
  });
});
