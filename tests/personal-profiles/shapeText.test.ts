/**
 * add-personal-test-profiles task 4.4: free text keeps its shape and loses its words (design D6). The mail bodies are
 * the D2-style shape cases of src/shared/node/emailMarkup.shape.test.ts; the other texts are made up for the test.
 */
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Root as HtmlRoot, Nodes as HtmlNode } from 'hast';
import type { Root as MarkdownRoot, Nodes as MarkdownNode } from 'mdast';
import { describe, expect, it } from 'vitest';
import { renderEmailMarkdown } from '../../src/shared/node/emailMarkup';
import { classifyAppleMailMailbox } from '../../src/db/apple/appleMailMailboxRole';
import { Pseudonymizer } from '../../scripts/personal-profiles/pseudonym';
import { TextShaper, keptJsonValue } from '../../scripts/personal-profiles/shapeText';

const KEY = Buffer.alloc(32, 5);
const shaper = (key = KEY): TextShaper => new TextShaper(new Pseudonymizer(key));

// The exact bodies of emailMarkup.shape.test.ts: what Brief wrote and what Gmail returned.
const OWN =
  '<p style="margin:0 0 12px">Test D2 has a table below.</p>\n<table style="border-collapse:collapse">\n<thead>\n<tr>\n<th>Name</th>\n<th>Qty</th>\n<th>Note</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>Apples</td>\n<td>3</td>\n<td>red &#x26; green</td>\n</tr>\n<tr>\n<td></td>\n<td></td>\n<td></td>\n</tr>\n</tbody>\n</table>';
const GMAIL =
  '<div dir="ltr"><div><p style="margin:0px 0px 12px">Test D2 has a table below.</p>\r\n<table style="border-collapse:collapse">\r\n<thead>\r\n<tr>\r\n<th>Name</th>\r\n<th>Qty</th>\r\n<th>Note</th>\r\n</tr>\r\n</thead>\r\n<tbody>\r\n<tr>\r\n<td>Apples</td>\r\n<td>3</td>\r\n<td>red &amp; green</td>\r\n</tr>\r\n<tr>\r\n<td></td>\r\n<td></td>\r\n<td></td>\r\n</tr>\r\n</tbody></table></div></div>\r\n';
const LINKED = `<!-- tracking comment with secret words -->
<blockquote class="gmail_quote"><blockquote><p data-tracking="campaign-alpha">Reply from Avery Example about the quarterly
budget, see <a href="https://www.example.org/reports/2026/summary.html?utm=1">the summary</a>,
<a href="mailto:avery.example@example.org" title="Write to Avery">avery.example@example.org</a> and
<a href="tel:+12025550143">call</a>.</p><img src="https://cdn.example.net/images/portrait.png" alt="Portrait of Avery"></blockquote></blockquote>`;

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const lines = (text: string): number => text.split('\n').length;
// Words of the link and address forms themselves (https, example) are left out of the comparison.
const FORM_WORDS = new Set(['https', 'example', 'invalid', 'mailto']);
const longWords = (text: string): string[] =>
  (text.match(/\p{L}{5,}/gu) ?? []).map((w) => w.toLowerCase()).filter((w) => !FORM_WORDS.has(w));
const emoji = (text: string): number => (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;

function htmlTree(html: string): HtmlRoot {
  return unified().use(rehypeParse, { fragment: true }).parse(html);
}
function elements(node: HtmlNode, out: string[] = []): string[] {
  if (node.type === 'element') out.push(node.tagName);
  if ('children' in node) for (const child of node.children) elements(child as HtmlNode, out);
  return out;
}
function htmlText(node: HtmlNode): string {
  if (node.type === 'text') return node.value;
  if ('children' in node) return node.children.map((child) => htmlText(child as HtmlNode)).join('');
  return '';
}
function attributes(node: HtmlNode, name: string, out: string[] = []): string[] {
  if (node.type === 'element' && node.properties[name] !== undefined) out.push(String(node.properties[name]));
  if ('children' in node) for (const child of node.children) attributes(child as HtmlNode, name, out);
  return out;
}
function depth(node: HtmlNode, tag: string, level = 0): number {
  const own = node.type === 'element' && node.tagName === tag ? level + 1 : level;
  let max = own;
  if ('children' in node) for (const child of node.children) max = Math.max(max, depth(child as HtmlNode, tag, own));
  return max;
}
function markdownTypes(node: MarkdownNode, out: string[] = []): string[] {
  out.push(node.type);
  if ('children' in node) for (const child of node.children) markdownTypes(child as MarkdownNode, out);
  return out;
}
const markdownTree = (text: string): MarkdownRoot => unified().use(remarkParse).use(remarkGfm).parse(text);

describe('plain text', () => {
  const SOURCE = `Hello Avery,\n\nThe quarterly budget meeting moved to 14:30 on Thursday!\n  - Bring 3 copies 🎉🎉\n  - Call +1 (202) 555-0143 or write avery.example@example.org.\nSee https://www.example.org/plans/q3.pdf, thanks.\n\nJORDAN`;

  it('keeps words, lines, punctuation, case, digit places and emoji, and loses every long word', () => {
    const out = shaper().plain(SOURCE);
    expect(words(out)).toBe(words(SOURCE));
    expect(lines(out)).toBe(lines(SOURCE));
    expect(emoji(out)).toBe(emoji(SOURCE));
    const plain = 'Hello Avery, the meeting moved: (really) to 14:30 — on Thursday?! Yes; "quoted" text.';
    const shaped = shaper().plain(plain);
    expect(shaped.replace(/[\p{L}\p{N}]/gu, '')).toBe(plain.replace(/[\p{L}\p{N}]/gu, ''));
    expect(shaped.replace(/\p{L}/gu, 'a').replace(/\p{N}/gu, '0').length).toBe(plain.length);
    expect(shaped).toMatch(/^[A-Z][a-z]{4} [A-Z][a-z]{4},/);
    expect(out).toMatch(/\n\n[A-Z]{6}$/);
    for (const word of longWords(SOURCE)) expect(longWords(out), word).not.toContain(word);
    expect(out).not.toContain('(202) 555-0143');
    expect(out).toContain(new Pseudonymizer(KEY).value('email', 'avery.example@example.org'));
    expect(out).toMatch(/https:\/\/example\.invalid\/[a-z0-9]+\/[a-z0-9]+\.pdf,/);
  });

  it('is the same for one key and differs for another', () => {
    expect(shaper().plain(SOURCE)).toBe(shaper().plain(SOURCE));
    expect(shaper(Buffer.alloc(32, 6)).plain(SOURCE)).not.toBe(shaper().plain(SOURCE));
  });
});

describe('mail HTML', () => {
  it('keeps the element structure, the table size, attributes and character references of the D2 bodies', () => {
    for (const source of [OWN, GMAIL]) {
      const out = shaper().html(source);
      const before = htmlTree(source);
      const after = htmlTree(out);
      expect(elements(after)).toEqual(elements(before));
      expect(attributes(after, 'style')).toEqual(attributes(before, 'style'));
      expect(attributes(after, 'dir')).toEqual(attributes(before, 'dir'));
      expect(words(htmlText(after))).toBe(words(htmlText(before)));
      expect(lines(htmlText(after))).toBe(lines(htmlText(before)));
      expect(htmlText(after)).toContain(' & ');
      for (const word of longWords(htmlText(before))) expect(longWords(htmlText(after)), word).not.toContain(word);
    }
  });

  it('keeps quotation depth and link count, moves targets to example.invalid, and drops comments and tracking', () => {
    const p = new Pseudonymizer(KEY);
    const out = shaper().html(LINKED);
    const before = htmlTree(LINKED);
    const after = htmlTree(out);
    expect(elements(after)).toEqual(elements(before));
    expect(depth(after, 'blockquote')).toBe(2);
    const hrefs = attributes(after, 'href');
    expect(hrefs).toHaveLength(3);
    expect(hrefs[0]).toMatch(/^https:\/\/example\.invalid\/[a-z0-9]+\/[a-z0-9]+\/[a-z0-9]+\.html\?q=[a-z0-9]+$/);
    expect(hrefs[1]).toBe(`mailto:${p.value('email', 'avery.example@example.org')}`);
    expect(hrefs[2]).toBe(`tel:${p.value('phone', '+12025550143')}`);
    expect(attributes(after, 'src')[0]).toMatch(/^https:\/\/example\.invalid\/[a-z0-9]+\/[a-z0-9]+\.png$/);
    expect(attributes(after, 'alt')[0]).not.toContain('Portrait');
    expect(attributes(after, 'title')[0]).not.toContain('Avery');
    expect(attributes(after, 'className')).toEqual([p.value('opaque', 'gmail_quote')]);
    expect(out).not.toContain('<!--');
    expect(out).not.toContain('data-tracking');
    for (const word of ['tracking', 'secret', 'campaign', 'avery', 'example.org', 'quarterly', 'budget', 'portrait'])
      expect(out.toLowerCase(), word).not.toContain(word);
  });

  // Marketing mail: brand and campaign words in class names, ids, styles, fonts, CSS strings and comments.
  const BRANDED = `<!doctype html><html><head><title>Zephyrtitle offer</title>
<meta name="description" content="Zephyrmeta deals">
<style>/* Zephyrcssnote */
@font-face { font-family: "Zephyrfont"; src: url(https://fonts.example.org/zephyr.woff2); }
.zephyrbrand-header, #zephyrcampaign > p { font-family: 'Zephyrfont', Arial, sans-serif; color: #fff; }
.zephyrbrand-header::after { content: "Zephyrslogan"; }
[class~="zephyrbrand-header"] { --zephyrcolor: #123; background: var(--zephyrcolor); }
</style></head><body>
<!--[if mso]><p>Zephyrcomment</p><![endif]-->
<table class="zephyrbrand-header main" id="zephyrcampaign" style="font-family:Zephyrfont,Helvetica;border-collapse:collapse"><tr>
<td headers="zephyrcampaign"><font face="Zephyrfont, Arial">Hello</font>
<a href="#zephyrcampaign" aria-label="Zephyrlabel">top</a>
<label for="zephyrfield">Name</label><input id="zephyrfield" placeholder="Zephyrhint" value="Zephyrvalue">
<img alt="Zephyralt" title="Zephyrtip" src="data:image/png;base64,WmVwaHlyZGF0YQ==" srcset="https://cdn.example.org/zephyr.png 1x, https://cdn.example.org/zephyr2.png 2x">
<svg><text x="1" y="2">Zephyrsvg</text></svg>
<div style="background-image:url('data:image/jpeg;base64,WmVwaHlyZGF0YQ==')">x</div>
</td></tr></table></body></html>`;

  it('gives class names and ids one opaque output that the selectors and id references of the document still match', () => {
    const p = new Pseudonymizer(KEY);
    const out = shaper().html(BRANDED);
    const after = htmlTree(out);
    const brand = p.value('opaque', 'zephyrbrand-header');
    const campaign = p.value('opaque', 'zephyrcampaign');
    const field = p.value('opaque', 'zephyrfield');
    expect(attributes(after, 'className')).toEqual([`${brand},${p.value('opaque', 'main')}`]);
    expect(attributes(after, 'id')).toEqual([campaign, field]);
    expect(attributes(after, 'headers')).toEqual([campaign]);
    expect(attributes(after, 'htmlFor')).toEqual([field]);
    expect(attributes(after, 'href')).toEqual([`#${campaign}`]);
    // The selectors of the style block name the same outputs.
    expect(out).toContain(`.${brand},`);
    expect(out).toContain(`#${campaign} > p`);
    expect(out).toContain(`.${brand}::after`);
    expect(out).toContain(`[class~="${brand}"]`);
    // The same document gives the same output.
    expect(shaper().html(BRANDED)).toBe(out);
  });

  it('rewrites fonts, CSS strings, custom properties, links and data URIs, and drops every comment', () => {
    const out = shaper().html(BRANDED);
    const after = htmlTree(out);
    expect(out.toLowerCase()).not.toContain('zephyr');
    expect(out).not.toContain('<!--');
    expect(out).toContain('Arial, sans-serif');
    expect(out).toContain('Helvetica');
    expect(out).toContain('border-collapse:collapse');
    expect(out).toMatch(/content: "[A-Z][a-z]{11}"/);
    const color = new Pseudonymizer(KEY).value('opaque', 'zephyrcolor');
    expect(out).toContain(`--${color}: #123; background: var(--${color})`);
    expect(out).toMatch(/src: url\(https:\/\/example\.invalid\/[a-z0-9]+\.woff2\)/);
    const [png] = attributes(after, 'src');
    expect(png).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(out).toMatch(/url\(data:image\/jpeg;base64,\/9j\//);
    expect(attributes(after, 'srcSet')[0]).toMatch(
      /^https:\/\/example\.invalid\/\S+ 1x, https:\/\/example\.invalid\/\S+ 2x$/,
    );
    for (const name of ['alt', 'title', 'placeholder', 'value', 'ariaLabel', 'content'])
      expect(attributes(after, name)[0], name).toMatch(/^[A-Z][a-z]+/);
    expect(htmlText(after)).toMatch(/^[A-Z][a-z]{10} [a-z]{5}/);
  });

  it('keeps the kept fonts and the CSS keywords, and gives a brand font the plain rule', () => {
    const s = shaper();
    expect(s.css('font-family: "Helvetica Neue", Arial, sans-serif; font-weight: bold', 'declarationList')).toBe(
      'font-family: "Helvetica Neue", Arial, sans-serif; font-weight: bold',
    );
    expect(s.css('font: italic bold 12px/30px Georgia, serif', 'declarationList')).toBe(
      'font: italic bold 12px/30px Georgia, serif',
    );
    const brand = s.css("font-family:'Zephyr Sans',serif", 'declarationList');
    expect(brand).toMatch(/^font-family:'[A-Z][a-z]{5} [A-Z][a-z]{3}',serif$/);
    expect(s.css('margin:0 0 12px;color:red', 'declarationList')).toBe('margin:0 0 12px;color:red');
  });

  it('keeps the shape of a Markdown HTML snippet with the same class, id and style rules', () => {
    const p = new Pseudonymizer(KEY);
    const out = shaper().htmlSnippet('<span class="zephyrbrand" id="zephyrid" style="font-family:Zephyrfont">x</span>');
    expect(out).toBe(
      `<span class="${p.value('opaque', 'zephyrbrand')}" id="${p.value('opaque', 'zephyrid')}" style="${shaper().css('font-family:Zephyrfont', 'declarationList')}">${shaper().plain('x')}</span>`,
    );
    expect(out.toLowerCase()).not.toContain('zephyr');
  });
});

describe('Markdown', () => {
  const SOURCE = `# Weekly planning notes

One **two** three, with [the agenda](https://www.example.org/agenda/today) and [minutes](https://example.net/m).

> Quoted remark from Jordan
> > Nested reply about budgets

| Owner | Task | Status |
| --- | --- | --- |
| Avery | Prepare slides | done |
| Jordan | Review numbers | open |

- [x] Finished checklist entry
- [ ] Pending checklist entry with <b>inline markup</b>

\`\`\`js
const secretValue = 42;
\`\`\`

![diagram](https://cdn.example.net/pictures/diagram.png)
`;

  it('keeps the structure, lines, words, quotation depth, table size and link count', () => {
    const out = shaper().markdown(SOURCE);
    expect(markdownTypes(markdownTree(out))).toEqual(markdownTypes(markdownTree(SOURCE)));
    expect(lines(out)).toBe(lines(SOURCE));
    expect(words(out)).toBe(words(SOURCE));
    expect((out.match(/\]\(/g) ?? []).length).toBe((SOURCE.match(/\]\(/g) ?? []).length);
    for (const target of out.match(/\]\(([^)]+)\)/g) ?? []) expect(target).toMatch(/^\]\(https:\/\/example\.invalid\//);
    expect(out).toContain('> > ');
    expect(out).toContain('- [x] ');
    expect(out).toContain('```js');
    expect(out).toContain('<b>');
    for (const word of longWords(SOURCE)) expect(longWords(out), word).not.toContain(word);
  });

  it('keeps the shape of a body that the compose code renders', () => {
    const source = 'One **two** three.\n\n> Quote\n\n```\na\n\nb\n```';
    const out = shaper().markdown(source);
    const before = renderEmailMarkdown(source);
    const after = renderEmailMarkdown(out);
    if (before.kind !== 'ok' || after.kind !== 'ok') throw Error('render failed');
    expect(elements(htmlTree(after.html))).toEqual(elements(htmlTree(before.html)));
  });
});

describe('JSON, file names and paths', () => {
  it('keeps the keys and structure of JSON and rewrites the values by their kind', () => {
    const p = new Pseudonymizer(KEY);
    const source = JSON.stringify({
      to: [{ name: 'Avery Example', email: 'avery.example@example.org' }],
      subject: 'Quarterly budget review',
      kind: 'reply',
      count: 3,
      sentAt: 1_765_000_000_000,
      html: '<p>Hello <b>Jordan</b></p>',
      threadId: '18c7f2a9d4e5b6c1',
    });
    const out = JSON.parse(shaper().json(source)) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(Object.keys(JSON.parse(source) as object));
    const to = (out.to as Array<{ name: string; email: string }>)[0]!;
    expect(to.name).toBe(p.value('name', 'Avery Example'));
    expect(to.email).toBe(p.value('email', 'avery.example@example.org'));
    expect(out.kind).toBe('reply');
    expect(out.count).toBe(3);
    expect(out.sentAt).toBe(1_765_000_000_000 + p.time.offsetMs);
    expect(out.subject).not.toContain('budget');
    expect(String(out.html)).toMatch(/^<p>[A-Za-z]+ <b>[A-Za-z]+<\/b><\/p>$/);
    expect(out.threadId).toBe(p.value('opaque', '18c7f2a9d4e5b6c1'));
    // Text that is not JSON gets the plain-text rule.
    expect(shaper().json('Quarterly budget')).toBe(shaper().plain('Quarterly budget'));
  });

  it('keeps the extension of a file name and the id parts of a path, the same name in both', () => {
    const s = shaper();
    const name = s.file('Quarterly Budget (2).xlsx');
    expect(name).toMatch(/^[A-Z][a-z]{8} [A-Z][a-z]{5} \(\d\)\.xlsx$/);
    const account = '7f9c2ba4-e88f-4a2b-9c3d-1e5f6a7b8c9d';
    expect(s.path(`${account}/Quarterly Budget (2).xlsx`)).toBe(`${account}/${name}`);
    expect(s.path('Projects/Plans/notes.md')).toMatch(/^[A-Z][a-z]+\/[A-Z][a-z]+\/[a-z]+\.md$/);
  });

  it('keeps the scheme and the role mailbox names of an Apple Mail mailbox URL, so Inbox and roles still match', () => {
    const s = shaper();
    const p = new Pseudonymizer(KEY);
    const account = '7F9C2BA4-E88F-4A2B-9C3D-1E5F6A7B8C9D';
    const kept = [
      `imap://${account}/INBOX`,
      `imap://${account}/%49NBOX`,
      `local://${account}/Sent%20Messages`,
      `imap://${account}/%5BGmail%5D/Sent%20Mail`,
      `imap://${account}/INBOX.Drafts`,
      `imap://${account}/Itens%20Enviados`,
      `imap://${account}/Deleted%20Messages`,
    ];
    for (const url of kept) {
      const out = s.format(url, 'mailbox');
      expect(out, url).toBe(url);
      expect(classifyAppleMailMailbox(out), url).toBe(classifyAppleMailMailbox(url));
    }
    // An authority that is no id gets the opaque pseudonym; the path stays when it names a role.
    expect(s.format('imap://quillon%40example.org@imap.example.org/INBOX', 'mailbox')).toBe(
      `imap://${p.value('opaque', 'quillon%40example.org@imap.example.org')}/INBOX`,
    );
    // A folder of the user loses its words and stays the same folder in every row.
    const folder = s.format(`imap://${account}/Clients/Quillon%20Plans`, 'mailbox');
    expect(folder.startsWith(`imap://${account}/`)).toBe(true);
    expect(folder).not.toMatch(/Clients|Quillon|Plans/);
    expect(classifyAppleMailMailbox(folder)).toBeNull();
    expect(s.format(`imap://${account}/Clients/Quillon%20Plans`, 'mailbox')).toBe(folder);
    // A value that is no mailbox URL gets the path rule.
    expect(s.format('Quillon/Plans', 'mailbox')).toBe(s.path('Quillon/Plans'));
  });
});

describe('the leak causes of the first real build (invented values of the same shape)', () => {
  // Text that a mail parser reads as tags: an address in angle brackets, and an attribute value with a stray quote.
  const MALFORMED = `<div><p>Write to <quillon7avery@mailhost class="prh"> soon.</p>
<img alt="Zephyr deal " dreams of zephyrviolets," an offer" src="https://cdn.example.net/a.png">
<grammarly-zephyrwidget data-x="1"></grammarly-zephyrwidget>
<table automation-id="zephyrtable" ems:zephyrheader="" draggable="true" spellcheck="false" contenteditable="false" bgcolor="#ffffff"><tr><td>Cell</td></tr></table></div>`;

  it('rewrites element and attribute names that HTML does not know, and keeps the known ones', () => {
    const out = shaper().html(MALFORMED);
    expect(out.toLowerCase()).not.toMatch(/quillon7avery|mailhost|zephyr/);
    // The names of known attributes stay (their values keep the rule of their kind).
    for (const kept of [' draggable="', ' spellcheck="', ' contenteditable="', 'bgcolor="#ffffff"', '<table', '<img'])
      expect(out, kept).toContain(kept);
    // One name gives one output in every document.
    expect(shaper().html('<grammarly-zephyrwidget></grammarly-zephyrwidget>')).toContain(
      `<${new Pseudonymizer(KEY).value('opaque', 'grammarly-zephyrwidget')}>`,
    );
  });

  it('rewrites unknown attribute names and the bare words of a tag in a Markdown HTML snippet', () => {
    const out = shaper().htmlSnippet('<a zephyrdeal quillon="x" class="c" href="https://example.org/a">go</a>');
    expect(out.toLowerCase()).not.toMatch(/zephyrdeal|quillon/);
    expect(out).toMatch(
      /^<a [a-z]{10} [a-z]{7}="[A-Za-z]" class="[a-z]" href="https:\/\/example\.invalid\/[a-z0-9]+">/,
    );
  });

  it('rewrites animation names, unknown property names, unknown attribute selectors and raw CSS text', () => {
    const p = new Pseudonymizer(KEY);
    const css = `@-webkit-keyframes zephyrslide { from { opacity: 0 } }
.a { -webkit-animation: zephyrslide 2s linear infinite; animation-name: zephyrslide; }
.b { -webkit-text-zephyrdecor-in-effect: underline; zephyrspace: nowrap; undefined: ,Zephyrfontname,; }
a[x-zephyr-detectors] { color: inherit !important; }
* [summary=zephyrrollover]:hover > img { max-height: 0 }
body > a {display: none} // this hides the zephyrgrid links automatically zephyrappended
@media (prefers-color-scheme: dark) { #zephyrid .zephyrclass { color: #808080 !important; } }
@import url (http://fonts.zephyrapis.com/css?family=Open+Sans);`;
    const out = shaper().css(css);
    expect(out.toLowerCase()).not.toContain('zephyr');
    const slide = p.value('opaque', 'zephyrslide');
    expect(out).toContain(`@-webkit-keyframes ${slide}`);
    expect(out).toContain(`-webkit-animation: ${slide} 2s linear infinite`);
    expect(out).toContain(`animation-name: ${slide}`);
    for (const kept of [
      'opacity: 0',
      'color: inherit !important',
      '@media (prefers-color-scheme: dark)',
      '#808080',
      'display: none',
    ])
      expect(out, kept).toContain(kept);
    // The attribute selector and the attribute of the document get one output.
    const html = shaper().html('<style>a[x-zephyr-detectors] { color: red }</style><a x-zephyr-detectors="">x</a>');
    expect(html).toContain(`a[${p.value('opaque', 'x-zephyr-detectors')}]`);
    expect(html).toContain(`<a ${p.value('opaque', 'x-zephyr-detectors')}="">`);
  });

  it('rewrites unknown property names and raw words of a style attribute, and keeps the Office properties', () => {
    const s = shaper();
    const out = s.css(
      'color-scheme: normal; supported-zephyr-schemes: normal; zephyrspace: nowrap; mso-hide: all; ' +
        'font-family: " Zephyrfont" undefined: ,Zephyrbrand,; color: red',
      'declarationList',
    );
    expect(out.toLowerCase()).not.toContain('zephyr');
    for (const kept of ['color-scheme: normal;', 'mso-hide: all', 'color: red']) expect(out, kept).toContain(kept);
  });

  it('keeps the type and size of a content disposition and gives the file name parameters the file rule', () => {
    const s = shaper();
    const name = "Avery Quillon's Lease Agreement.pdf";
    expect(
      s.format(
        `attachment; filename="${name}"; size=5729467; creation-date="Mon, 1 Jun 2026 10:00:00 GMT"`,
        'disposition',
      ),
    ).toBe(`attachment; filename="${s.file(name)}"; size=5729467`);
    expect(s.format('inline; filename=Quillon-Plan.png', 'disposition')).toBe(
      `inline; filename=${s.file('Quillon-Plan.png')}`,
    );
    expect(s.format("attachment; filename*=UTF-8''Quillon%20Plan.pdf", 'disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent(s.file('Quillon Plan.pdf'))}`,
    );
    expect(s.format('inline', 'disposition')).toBe('inline');
    expect(s.format('attachment; zephyr="quillon"', 'disposition')).toBe('attachment');
  });

  it('keeps a JSON code under an enum key only when no part of it is an id', () => {
    expect(keptJsonValue('service', 'x-apple:Q7ZPX4MKR')).toBe(false);
    for (const code of ['text/x-amp-html', 'glm-5.3', 'gpt-4o-mini', 'application/vnd.ms-excel', 'ISO-8859-1', 'reply'])
      expect(keptJsonValue('kind', code), code).toBe(true);
    const out = JSON.parse(shaper().json(JSON.stringify({ service: 'x-apple:Q7ZPX4MKR' }))) as { service: string };
    expect(out.service).not.toContain('Q7ZPX4MKR');
  });
});
