/**
 * The `text` class of the personal fixture (add-personal-test-profiles design D6): free text keeps its shape and loses
 * its words. Every rule is deterministic for one key: the words of one text come from a keyed stream seeded by that
 * text (case-folded), so one text gives one output, and one word in two texts gives two different words.
 *
 * - Plain text: each word becomes a word of the same length and case pattern (fixed syllables; a letter of the same
 *   script for other scripts), each digit another digit, each emoji another emoji. Punctuation, whitespace, line
 *   structure and character references stay. Addresses, phone numbers and links in the text get their pseudonyms.
 * - Mail HTML: parsed with rehype-parse (the parser of src/shared/node/emailMarkup.ts) and written back with
 *   rehype-stringify. Text nodes get the plain rule; elements, tables, quotation levels and the layout attributes
 *   stay; link and image targets get the link pseudonym (a `data:` URI becomes a generated one of the same media type);
 *   `alt`, `title`, `aria-label`, `placeholder`, `value`, `<meta content>` and other text attributes get the plain
 *   rule; comments (also conditional comments), scripts, event handlers and `data-*` (tracking) attributes go.
 *   Element and attribute names that HTML, SVG and MathML do not know get the opaque pseudonym: text that the parser
 *   read as a tag (`<name@host>`, the words after a stray quote in an attribute) and vendor names.
 * - Class names and ids can hold brand and campaign words: each class name and id gets the opaque pseudonym, so one
 *   name gives one output in every document, and the selectors of `<style>` blocks and the id references (`for`,
 *   `headers`, `aria-labelledby`, `href="#id"`) still match.
 * - CSS (`<style>` blocks and `style` attributes) is parsed with css-tree: selectors get the class and id rule,
 *   `url(...)` the link rule, quoted strings (`content: "..."`) the plain rule, custom property names the opaque
 *   pseudonym, and font family names that are not in KEPT_FONTS or a CSS keyword the plain rule (also the `face`
 *   attribute). Keyframes and animation names, unknown property names, unknown element and attribute names of
 *   selectors get the opaque pseudonym, and words of a value of an unknown property the plain rule. CSS that css-tree
 *   cannot parse keeps only its CSS words. Comments go. Property names, keywords, numbers and colours stay.
 * The words that the rule keeps on purpose (KEPT_MARKUP_WORDS, CSS_PROPERTIES, CSS_KEYWORDS) are exported: the leak
 * check (leakCheck.ts) reads the same lists, so the two cannot drift.
 * - Markdown: the plain rule over the source keeps the Markdown syntax, because syntax is punctuation. The parts that
 *   it would break are found with remark-parse and remark-gfm (the parsers of the compose code) and handled on their
 *   own: inline HTML gets the HTML snippet rule, task list boxes and code fence languages stay.
 * - JSON: the structure and the keys stay; each string value gets the rule of its key (names, addresses, phone
 *   numbers, links, enums, ids, times), else the rule of its form; times move with the time shift.
 * - File names keep their extension; relative paths keep Brief's own ids and give each other part the file rule. A
 *   MIME content disposition keeps its type and size, and its file name parameters get the file rule.
 */
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import rehypeStringify from 'rehype-stringify';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Root as HtmlRoot, RootContent as HtmlContent, Element as HtmlElement } from 'hast';
import type { Nodes as MarkdownNode } from 'mdast';
import {
  definitionSyntax,
  lexer as cssLexer,
  parse as parseCss,
  walk as walkCss,
  type CssNode,
  type DSNode,
  type WalkContext,
} from 'css-tree';
import { html as htmlSchema, normalize, svg as svgSchema } from 'property-information';
import { classifyAppleMailMailbox } from '../../src/db/apple/appleMailMailboxRole';
import { splitAppleMailboxUrl } from '../../src/db/apple/appleMailMailboxUrl';
import { syllableWord, looksLikeAddress, type KeyedStream, type Pseudonymizer } from './pseudonym';
import type { TextFormat } from './columnClasses';

export interface TextShaperOptions {
  /** True for a value that is one of Brief's own ids, which stays (JSON values and path parts). */
  keepId?: (value: string) => boolean;
}

const EMOJI = ['🙂', '👍', '🎉', '✅', '📎', '🌟', '💡', '🔔'];
const SCRIPTS: ReadonlyArray<[RegExp, string]> = [
  [/\p{Script=Han}/u, '甲乙丙丁戊己庚辛壬癸'],
  [/\p{Script=Hiragana}/u, 'あいうえおかきくけこ'],
  [/\p{Script=Katakana}/u, 'アイウエオカキクケコ'],
  [/\p{Script=Hangul}/u, '가나다라마바사아자차'],
  [/\p{Script=Cyrillic}/u, 'абвгдежзик'],
  [/\p{Script=Greek}/u, 'αβγδεζηθικ'],
  [/\p{Script=Arabic}/u, 'ابتثجحخدرز'],
  [/\p{Script=Hebrew}/u, 'אבגדהוזחטי'],
  [/\p{Script=Thai}/u, 'กขคงจฉชซญด'],
  [/\p{Script=Devanagari}/u, 'कखगघचछजझटठ'],
];

/**
 * The tokens of plain text, in order of precedence: a link, an address, a phone number, a character reference, an
 * emoji, a word, a digit run. Everything between tokens (punctuation, whitespace, symbols) stays.
 */
const TOKEN_RE =
  /(?<url>\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+|\bmailto:[^\s<>"'`]+|\btel:[+\d().-]+)|(?<email>[^\s@<>()"',;:[\]]+@[^\s@<>()"',;:[\]]+\.[A-Za-z]{2,})|(?<phone>\+?\(?\d[\d().\- ]{5,}\d)|(?<entity>&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)|(?<emoji>\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*)|(?<word>\p{L}[\p{L}\p{M}]*)|(?<digits>\p{Nd}+)/gu;
/** The same tokens without links, addresses and references, for text that has none of `@`, `:` and `&`. */
const SIMPLE_TOKEN_RE =
  /(?<phone>\+?\(?\d[\d().\- ]{5,}\d)|(?<emoji>\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*)|(?<word>\p{L}[\p{L}\p{M}]*)|(?<digits>\p{Nd}+)/gu;
const TRAILING_PUNCTUATION_RE = /[.,;:!?)\]}'"]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTML_RE = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/i;

// HTML attributes, by hast property name.
const URL_PROPS = new Set([
  'href',
  'src',
  'action',
  'background',
  'poster',
  'cite',
  'longDesc',
  'formAction',
  'codeBase',
  'xLinkHref',
  'dynsrc',
  'lowsrc',
  'profile',
  'manifest',
  'icon',
  'data',
  'useMap',
]);
/** Structure and presentation: these stay, because the render and compose code depend on them. */
const KEPT_PROPS = new Set([
  'width',
  'height',
  'align',
  'vAlign',
  'border',
  'cellPadding',
  'cellSpacing',
  'colSpan',
  'rowSpan',
  'dir',
  'lang',
  'type',
  'rel',
  'target',
  'bgColor',
  'color',
  'size',
  'span',
  'start',
  'reversed',
  'scope',
  'role',
  'tabIndex',
  'hidden',
  'checked',
  'disabled',
  'frame',
  'rules',
  'noWrap',
  'clear',
  'charSet',
  'httpEquiv',
  'media',
  'sizes',
  'crossOrigin',
  'referrerPolicy',
  'loading',
  'decoding',
  'xmlns',
  'xmlLang',
  'xmlnsXLink',
  'hSpace',
  'vSpace',
  'frameBorder',
  'marginWidth',
  'marginHeight',
  'scrolling',
  'compact',
  'language',
]);
/** Attributes whose value is a list of ids of the same document: each id gets the id rule (opaque pseudonym). */
const ID_REF_PROPS = new Set([
  'htmlFor',
  'headers',
  'ariaLabelledBy',
  'ariaDescribedBy',
  'ariaControls',
  'ariaOwns',
  'ariaFlowTo',
  'ariaDetails',
  'ariaErrorMessage',
  'ariaActiveDescendant',
  'list',
  'form',
  'itemRef',
]);
const DROPPED_PROP_RE = /^(data[A-Z0-9]|on[A-Z]|ping$|nonce$|integrity$)/;
/** The same rules for raw attribute names, in an HTML snippet of Markdown. */
const URL_ATTRS = new Set(['href', 'src', 'action', 'background', 'poster', 'cite', 'longdesc', 'srcset']);
const KEPT_ATTRS = new Set([
  'width',
  'height',
  'align',
  'valign',
  'border',
  'cellpadding',
  'cellspacing',
  'colspan',
  'rowspan',
  'dir',
  'lang',
  'type',
  'rel',
  'target',
  'bgcolor',
  'color',
  'size',
  'start',
  'scope',
  'role',
]);

/**
 * Font families that stay: the generic families and the fonts that come with the common systems and mail clients.
 * Any other family name (a brand font) gets the plain rule.
 */
export const KEPT_FONTS: readonly string[] = [
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
  '-apple-system',
  'blinkmacsystemfont',
  'arial',
  'arial black',
  'helvetica',
  'helvetica neue',
  'verdana',
  'tahoma',
  'trebuchet ms',
  'times',
  'times new roman',
  'georgia',
  'garamond',
  'courier',
  'courier new',
  'calibri',
  'cambria',
  'candara',
  'consolas',
  'constantia',
  'corbel',
  'aptos',
  'segoe ui',
  'segoe ui emoji',
  'segoe ui symbol',
  'apple color emoji',
  'noto color emoji',
  'lucida grande',
  'lucida sans unicode',
  'lucida console',
  'palatino',
  'palatino linotype',
  'book antiqua',
  'century gothic',
  'gill sans',
  'optima',
  'menlo',
  'monaco',
  'roboto',
  'open sans',
  'lato',
];
const KEPT_FONT_SET = new Set(KEPT_FONTS);
const KEPT_FONT_WORDS = new Set(KEPT_FONTS.flatMap((font) => font.split(' ')));

/** The property names and keywords of CSS, from the data of css-tree (the CSS parser of the app). */
function cssVocabulary(): { properties: string[]; keywords: string[] } {
  const data = cssLexer as unknown as {
    properties: Record<string, { syntax: DSNode | null }>;
    types: Record<string, { syntax: DSNode | null }>;
  };
  const keywords = new Set<string>();
  for (const entry of [...Object.values(data.properties), ...Object.values(data.types)])
    if (entry.syntax)
      definitionSyntax.walk(entry.syntax, (node: DSNode) => {
        if (node.type === 'Keyword') keywords.add(node.name.toLowerCase());
      });
  return { properties: Object.keys(data.properties), keywords: [...keywords] };
}
const CSS_DATA = cssVocabulary();
/** Every CSS property name that css-tree knows, and the descriptors of its at-rules (`src`): these stay in a style. */
export const CSS_PROPERTIES: readonly string[] = [
  ...new Set([
    ...CSS_DATA.properties,
    ...Object.values(
      (cssLexer as unknown as { atrules: Record<string, { descriptors: Record<string, unknown> | null }> }).atrules,
    ).flatMap((atrule) => Object.keys(atrule.descriptors ?? {})),
  ]),
];
/** Every CSS keyword of css-tree's property and type syntaxes: these stay in a style. */
export const CSS_KEYWORDS: readonly string[] = CSS_DATA.keywords;
const CSS_KEYWORD_SET = new Set(CSS_KEYWORDS);
const CSS_PROPERTY_SET = new Set(CSS_PROPERTIES);
const VENDOR_PREFIX_RE = /^-(webkit|moz|ms|o|apple|khtml|epub)-/;

/**
 * The CSS words that stay besides the properties and keywords: at-rule names (css-tree's and the old vendor ones),
 * media features and their values, units, and `important`. Media queries and at-rule names stay as they are.
 */
const CSS_OTHER_WORDS: readonly string[] = [
  ...Object.keys((cssLexer as unknown as { atrules: Record<string, unknown> }).atrules),
  ...['viewport', 'document', 'font-feature-values', 'keyframes', 'important'],
  ...['width', 'height', 'aspect-ratio', 'orientation', 'resolution', 'color', 'color-index', 'monochrome', 'scan'],
  ...['grid', 'update', 'overflow-block', 'overflow-inline', 'color-gamut', 'dynamic-range', 'video-dynamic-range'],
  ...['pointer', 'any-pointer', 'hover', 'any-hover', 'display-mode', 'inverted-colors', 'forced-colors'],
  ...['prefers-color-scheme', 'prefers-contrast', 'prefers-reduced-motion', 'prefers-reduced-transparency'],
  ...['prefers-reduced-data', 'scripting', 'device-width', 'device-height', 'device-aspect-ratio'],
  ...['device-pixel-ratio', 'min-device-pixel-ratio', 'max-device-pixel-ratio', 'transform-3d', 'min-resolution'],
  ...['max-resolution', 'only', 'not', 'and', 'or', 'all', 'screen', 'print', 'speech', 'handheld', 'tv'],
  ...['standalone', 'fullscreen', 'minimal-ui', 'browser', 'picture-in-picture', 'portrait', 'landscape'],
  ...['dark', 'light', 'reduce', 'no-preference', 'more', 'less', 'custom', 'active', 'fine', 'coarse'],
  ...['px', 'em', 'rem', 'ex', 'ch', 'pt', 'pc', 'cm', 'mm', 'in', 'vh', 'vw', 'vmin', 'vmax', 'deg', 'rad', 'turn'],
  ...['ms', 's', 'dpi', 'dpcm', 'dppx', 'fr', 'x', 'q'],
  ...['hover', 'focus', 'visited', 'link', 'first-child', 'last-child', 'only-child', 'nth-child', 'nth-of-type'],
  ...['first-of-type', 'last-of-type', 'is', 'where', 'has', 'before', 'after', 'first-line', 'first-letter'],
  ...['root', 'checked', 'disabled', 'empty', 'target', 'placeholder', 'selection', 'from', 'to', 'url'],
];
const CSS_OTHER_SET = new Set(CSS_OTHER_WORDS);

/** True for a CSS word that the CSS rule keeps: a property, a keyword or another CSS word, also with a vendor prefix. */
function cssWord(word: string): boolean {
  const lower = word.toLowerCase();
  const bare = lower.replace(VENDOR_PREFIX_RE, '');
  return [lower, bare].some((w) => CSS_PROPERTY_SET.has(w) || CSS_KEYWORD_SET.has(w) || CSS_OTHER_SET.has(w));
}

/** True for a CSS property name that css-tree knows, also with a vendor prefix, or a Microsoft Office property. */
function cssProperty(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    CSS_PROPERTY_SET.has(lower) ||
    CSS_PROPERTY_SET.has(lower.replace(VENDOR_PREFIX_RE, '')) ||
    /^mso-[a-z-]+$/.test(lower)
  );
}

/**
 * The element names of HTML (current and obsolete) and of SVG and MathML that stay. Any other element name is text
 * that a parser read as a tag (`<name@host>`, a stray `<word>`) or a custom element of a vendor: it gets the opaque
 * pseudonym, like a class name.
 */
export const KEPT_ELEMENTS: readonly string[] = [
  ...['a', 'abbr', 'acronym', 'address', 'applet', 'area', 'article', 'aside', 'audio', 'b', 'base', 'basefont'],
  ...['bdi', 'bdo', 'bgsound', 'big', 'blink', 'blockquote', 'body', 'br', 'button', 'canvas', 'caption', 'center'],
  ...['cite', 'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'dir', 'div'],
  ...['dl', 'dt', 'em', 'embed', 'fieldset', 'figcaption', 'figure', 'font', 'footer', 'form', 'frame', 'frameset'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'i', 'iframe', 'image', 'img'],
  ...['input', 'ins', 'isindex', 'kbd', 'keygen', 'label', 'legend', 'li', 'link', 'listing', 'main', 'map', 'mark'],
  ...['marquee', 'menu', 'menuitem', 'meta', 'meter', 'multicol', 'nav', 'nextid', 'nobr', 'noembed', 'noframes'],
  ...['noscript', 'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'plaintext', 'pre'],
  ...['progress', 'q', 'rb', 'rp', 'rt', 'rtc', 'ruby', 's', 'samp', 'script', 'search', 'section', 'select', 'slot'],
  ...['small', 'source', 'spacer', 'span', 'strike', 'strong', 'style', 'sub', 'summary', 'sup', 'table', 'tbody'],
  ...['td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'tt', 'u', 'ul', 'var'],
  ...['video', 'wbr', 'xmp', 'svg', 'math', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'],
  ...['text', 'tspan', 'defs', 'use', 'symbol', 'clippath', 'mask', 'pattern', 'lineargradient', 'radialgradient'],
  ...['stop', 'filter', 'foreignobject', 'desc', 'o:p'],
];
const KEPT_ELEMENT_SET = new Set(KEPT_ELEMENTS);

/** True for an attribute name that HTML or SVG knows (property-information, the schema of the HTML parser). */
function knownAttribute(name: string): boolean {
  const normal = normalize(name);
  return normal in htmlSchema.normal || normal in svgSchema.normal;
}
/** Every attribute name of the HTML and SVG schemas: these names stay; any other attribute name is rewritten. */
export const KEPT_ATTRIBUTE_NAMES: readonly string[] = [
  ...new Set(
    [...Object.values(htmlSchema.property), ...Object.values(svgSchema.property)].map((info) =>
      info.attribute.toLowerCase(),
    ),
  ),
];

/** The link types of `rel` and the script and style types of `type`: the values of kept attributes, by the HTML spec. */
const KEPT_ATTRIBUTE_VALUES: readonly string[] = [
  ...['alternate', 'author', 'bookmark', 'canonical', 'dns-prefetch', 'external', 'help', 'icon', 'license'],
  ...['manifest', 'modulepreload', 'next', 'nofollow', 'noopener', 'noreferrer', 'opener', 'pingback'],
  ...['preconnect', 'prefetch', 'preload', 'prerender', 'prev', 'search', 'stylesheet', 'tag', 'shortcut'],
  ...['apple-touch-icon', 'text/javascript', 'text/css', 'application/javascript', 'application/ld+json'],
  ...['module', 'importmap', 'text/x-amp-html', '_blank', '_self', '_parent', '_top'],
];

/**
 * The words that the text rule keeps in mail HTML because they are markup: the names of the elements and attributes
 * that HTML and SVG know, the values of kept attributes that the HTML spec defines, the kept font names, and the CSS
 * words besides the properties and keywords. The leak check takes these lists and the CSS lists as text that is in a
 * fixture for a reason other than the source.
 */
export const KEPT_MARKUP_WORDS: readonly string[] = [
  ...new Set(
    [
      ...URL_PROPS,
      ...KEPT_PROPS,
      ...ID_REF_PROPS,
      ...URL_ATTRS,
      ...KEPT_ATTRS,
      'class',
      'id',
      'style',
      'face',
      ...KEPT_ATTRIBUTE_NAMES,
      ...KEPT_ELEMENTS,
      ...KEPT_ATTRIBUTE_VALUES,
      ...CSS_OTHER_WORDS,
    ].map((name) => name.toLowerCase()),
  ),
  ...KEPT_FONTS,
];

// JSON keys.
const NAME_KEYS =
  /^(name|displayName|display_name|fullName|full_name|givenName|given_name|familyName|family_name|firstName|first_name|lastName|last_name|realName|real_name|senderName|sender_name|authorName|author|nickname|nickName)$/;
const EMAIL_KEYS = /^(email|emailAddress|email_address|mail|upn|userPrincipalName)$/i;
const PHONE_KEYS = /^(phone|phoneNumber|phone_number|mobile|mobilePhone|tel|telephone)$/i;
const URL_KEYS = /(url|Url|URL|href|Href|link|Link|src|permalink)$/;
const ID_KEYS = /(^id$|Id$|_id$|Ids$|_ids$|^key$|Key$|_key$|Guid$|guid$|Jid$|jid$|^ts$|Ts$|_ts$)/;
const TIME_KEYS =
  /(At|_at|Time|_time|^time|Timestamp|timestamp|Date|_date|^date|Ms|_ms|^ts$|Since|since|Until|until|Start|start|End|end)$/;
/** Keys whose value is one of a fixed set of codes. A value stays when it reads as a code. */
const ENUM_KEYS = new Set([
  'kind',
  'type',
  'role',
  'state',
  'status',
  'format',
  // A stored payload (a contact card's payload_json) must keep its body state, or the app refuses the record.
  'bodyStatus',
  'body_status',
  'bodyFormat',
  'body_format',
  'mimeType',
  'mime_type',
  'mime',
  'contentType',
  'content_type',
  'disposition',
  'mediaType',
  'media_type',
  'source',
  'action',
  'phase',
  'reason',
  'code',
  'errorCode',
  'error_code',
  'sentAs',
  'sent_as',
  'origin',
  'provider',
  'level',
  'mode',
  'direction',
  'subtype',
  'service',
  'encoding',
  'charset',
  'version',
  'scope',
  'policy',
  'stage',
  'outcome',
  'responseStatus',
  'response_status',
  'visibility',
  'transparency',
  'eventType',
  'event_type',
  'availability',
  'method',
  'context',
  'attention',
  'sync',
  'sort',
  'tier',
  'finish',
]);
const ENUM_VALUE_RE = /^[A-Za-z0-9_.:/+-]{1,40}$/;
/** A part of a code that is an id: 6 or more letters and digits with both a letter and a digit (`Q7ZPX4MKR`). */
const ID_PART_RE = /^(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,}$/;
/**
 * True for a JSON string value that the JSON rule keeps as it is: a code under an enum key. A value with a part that
 * is an id (a contact card's social profile `service` can hold a member id) is no code.
 */
export function keptJsonValue(key: string, value: string): boolean {
  return (
    ENUM_KEYS.has(key) &&
    ENUM_VALUE_RE.test(value) &&
    !value.split(/[^A-Za-z0-9]+/).some((part) => ID_PART_RE.test(part))
  );
}
/** A cache of the CSS rule: mail repeats the same style attributes many times. */
const CSS_CACHE_SIZE = 50_000;
const MS_EPOCH = [946_684_800_000, 4_102_444_800_000] as const;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export class TextShaper {
  private readonly keepId: ((value: string) => boolean) | undefined;
  private readonly cssCache = new Map<string, string>();

  constructor(
    readonly pseudonyms: Pseudonymizer,
    options: TextShaperOptions = {},
  ) {
    this.keepId = options.keepId;
  }

  /** The rule of one format. `variant` gives another output for the same input (a retry after a key conflict). */
  format(text: string, format: TextFormat, variant = 0): string {
    switch (format) {
      case 'plain':
        return this.plain(text, variant);
      case 'html':
        return this.html(text, variant);
      case 'markdown':
        return this.markdown(text, variant);
      case 'json':
        return this.json(text, variant);
      case 'file':
        return this.file(text, variant);
      case 'path':
        return this.path(text, variant);
      case 'mailbox':
        return this.mailbox(text, variant);
      case 'disposition':
        return this.disposition(text, variant);
    }
  }

  /** A record body by the record's body format (`html`, `markdown`, else plain text). */
  body(text: string, bodyFormat: string | null, variant = 0): string {
    if (bodyFormat === 'html') return this.html(text, variant);
    if (bodyFormat === 'markdown') return this.markdown(text, variant);
    return this.plain(text, variant);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Plain text.

  private seeded(text: string, variant: number): KeyedStream {
    return this.pseudonyms.stream('text', `${variant}\u0000${text.toLowerCase()}`);
  }

  plain(text: string, variant = 0): string {
    if (text === '') return text;
    const stream = this.seeded(text, variant);
    return text.replace(/[@:&]/.test(text) ? TOKEN_RE : SIMPLE_TOKEN_RE, (match, ...args: unknown[]) => {
      const groups = args[args.length - 1] as Record<string, string | undefined>;
      if (groups.url !== undefined) {
        const trail = TRAILING_PUNCTUATION_RE.exec(match)?.[0] ?? '';
        return this.pseudonyms.value('url', match.slice(0, match.length - trail.length)) + trail;
      }
      if (groups.email !== undefined) return this.pseudonyms.value('email', match);
      if (groups.phone !== undefined) return this.phoneRun(match, stream);
      if (groups.entity !== undefined) return match;
      if (groups.emoji !== undefined) return stream.pick(EMOJI);
      if (groups.word !== undefined) return this.word(match, stream);
      return this.digits(match, stream);
    });
  }

  private digits(text: string, stream: KeyedStream): string {
    return text.replace(/\p{Nd}/gu, () => String(stream.below(10)));
  }

  /** A run of phone characters: a phone pseudonym in the run's own format, else each digit replaced. */
  private phoneRun(run: string, stream: KeyedStream): string {
    const digits = run.replace(/\D/g, '');
    if (!run.startsWith('+') && digits.length < 10) return this.digits(run, stream);
    const fake = this.pseudonyms.value('phone', run).replace(/\D/g, '');
    if (digits.length !== 10 && digits.length !== 11) return `+${fake}`;
    const fill = digits.length === 10 ? fake.slice(1) : fake;
    let i = 0;
    return run.replace(/\d/g, () => fill[i++]!);
  }

  private word(word: string, stream: KeyedStream): string {
    if (/^[A-Za-z]+$/.test(word)) {
      // The common case: an ASCII word, lower case, capitalized or upper case.
      const lower = word.toLowerCase();
      let made = syllableWord(stream, word.length);
      for (let i = 0; i < 5 && made === lower; i++) made = syllableWord(stream, word.length);
      if (word === lower) return made;
      if (word === word.toUpperCase()) return made.toUpperCase();
      if (word.slice(1) === lower.slice(1)) return made.charAt(0).toUpperCase() + made.slice(1);
      let out = '';
      for (let i = 0; i < word.length; i++) out += word[i] === lower[i] ? made[i] : made[i]!.toUpperCase();
      return out;
    }
    const letters = [...word].filter((char) => !/\p{M}/u.test(char));
    const lower = letters.join('').toLowerCase();
    let out: string[];
    if (letters.every((char) => /\p{Script=Latin}/u.test(char))) {
      let made = syllableWord(stream, letters.length);
      for (let i = 0; i < 5 && made === lower; i++) made = syllableWord(stream, letters.length);
      out = made.split('');
    } else {
      out = letters.map((char) => {
        const set = SCRIPTS.find(([re]) => re.test(char))?.[1];
        return set ? set[stream.below(set.length)]! : 'abcdefghijklmnopqrstuvwxyz'[stream.below(26)]!;
      });
    }
    return out.map((char, i) => (letters[i] !== letters[i]!.toLowerCase() ? char.toUpperCase() : char)).join('');
  }

  // -------------------------------------------------------------------------------------------------------------
  // Links and HTML.

  /** A link target: the link pseudonym, for absolute, relative and fragment targets. */
  link(value: string): string {
    const v = value.trim();
    if (v === '') return v;
    if (v.startsWith('#')) return `#${this.pseudonyms.value('opaque', v.slice(1))}`;
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return this.pseudonyms.value('url', v);
    if (v.startsWith('//')) return this.pseudonyms.value('url', `https:${v}`);
    return this.pseudonyms.value('url', `https://relative.invalid/${v.replace(/^\/+/, '')}`);
  }

  private srcset(value: string): string {
    return value
      .split(',')
      .map((part) => {
        const [url = '', ...rest] = part.trim().split(/\s+/);
        return [this.link(url), ...rest].join(' ');
      })
      .join(', ');
  }

  /** A class name or an id: the opaque pseudonym, so one name gives one output in every document and in its CSS. */
  token(name: string): string {
    return name === '' ? name : this.pseudonyms.value('opaque', name);
  }

  /** A font family name: a kept font or a CSS keyword stays, any other name gets the plain rule. */
  private fontFamily(name: string, variant: number): string {
    const lower = name.trim().toLowerCase();
    // A name without quotes is one identifier per word (`Helvetica Neue`): a word of a kept font stays too.
    if (lower === '' || KEPT_FONT_SET.has(lower) || KEPT_FONT_WORDS.has(lower) || CSS_KEYWORD_SET.has(lower))
      return name;
    return this.plain(name, variant);
  }

  /** The `face` attribute: a list of font family names. */
  private fontFace(value: string, variant: number): string {
    return value
      .split(',')
      .map((part) => part.replace(/[^\s'"]+(?:\s+[^\s'"]+)*/, (family) => this.fontFamily(family, variant)))
      .join(',');
  }

  /**
   * CSS: a style sheet (a `<style>` block) or a declaration list (a `style` attribute). See the module comment. The
   * edits go into the source text, so the layout of the CSS stays.
   */
  css(text: string, context: 'stylesheet' | 'declarationList' = 'stylesheet', variant = 0): string {
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '');
    // A declaration list with no string, function, font, custom property or unknown property has nothing to rewrite.
    if (
      context === 'declarationList' &&
      !/["'(\\]|font|--/i.test(stripped) &&
      [...stripped.matchAll(/(?:^|;)\s*([-\w]+)\s*:/g)].every((m) => cssProperty(m[1]!))
    )
      return stripped;
    const cacheKey = `${context}\u0000${variant}\u0000${stripped}`;
    const cached = this.cssCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let out: string;
    try {
      out = this.cssEdits(stripped, context, variant);
    } catch {
      out = this.cssRaw(stripped, variant);
    }
    if (this.cssCache.size >= CSS_CACHE_SIZE) this.cssCache.clear();
    this.cssCache.set(cacheKey, out);
    return out;
  }

  private cssEdits(text: string, context: 'stylesheet' | 'declarationList', variant: number): string {
    const ast = parseCss(text, { context, positions: true, parseValue: true, onParseError: () => {} });
    const edits: Array<[number, number, string]> = [];
    const at = (node: CssNode): [number, number] => [node.loc!.start.offset, node.loc!.end.offset];
    const ident = (name: string): string => name.replace(/[^\p{L}\p{N}_-]/gu, (char) => `\\${char}`);
    const quoted = (original: string, value: string): string => {
      const quote = original.startsWith("'") ? "'" : '"';
      return `${quote}${value.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), `\\${quote}`).replace(/\n/g, '\\a ')}${quote}`;
    };
    const fontProperty = (context: WalkContext): boolean => {
      const property = context.declaration?.property.toLowerCase();
      return (property === 'font-family' || property === 'font') && context.function === null;
    };
    // The walk calls the visitor with the walk context as `this`.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const shaper = this;
    walkCss(ast, function (this: WalkContext, node: CssNode) {
      if (!node.loc) return;
      const [start, end] = at(node);
      switch (node.type) {
        case 'ClassSelector':
          edits.push([start, end, `.${ident(shaper.token(node.name))}`]);
          break;
        case 'IdSelector':
          edits.push([start, end, `#${ident(shaper.token(node.name))}`]);
          break;
        case 'AttributeSelector': {
          const attribute = node.name.name.toLowerCase();
          if (node.name.loc && !knownAttribute(attribute)) {
            const [from, to] = at(node.name);
            edits.push([from, to, ident(shaper.attributeName(attribute))]);
          }
          if (node.value?.loc) {
            const [from, to] = at(node.value);
            const value = node.value.type === 'String' ? node.value.value : node.value.name;
            // The value gets the rule of the attribute's value in the document, so the selector still matches.
            const out =
              attribute === 'class' || attribute === 'id'
                ? shaper.token(value)
                : URL_ATTRS.has(attribute)
                  ? shaper.link(value)
                  : KEPT_ATTRS.has(attribute)
                    ? value
                    : shaper.plain(value, variant);
            edits.push([from, to, node.value.type === 'String' ? quoted(text.slice(from, to), out) : ident(out)]);
          }
          // The name and value are done: the Identifier and String rules must not edit them again.
          return this.skip;
        }
        case 'TypeSelector':
          if (!/^[*|]|\|/.test(node.name) && !/keyframes$/i.test(this.atrule?.name ?? ''))
            edits.push([start, end, ident(shaper.elementName(node.name))]);
          break;
        case 'Url':
          // A link of the link rule has no space, quote or parenthesis, so it needs no quotes.
          edits.push([start, end, `url(${shaper.link(node.value)})`]);
          break;
        case 'String': {
          const value =
            this.atrule?.name.toLowerCase() === 'import' && this.declaration === null
              ? shaper.link(node.value)
              : fontProperty(this)
                ? shaper.fontFamily(node.value, variant)
                : shaper.plain(node.value, variant);
          edits.push([start, end, quoted(text.slice(start, end), value)]);
          break;
        }
        case 'Identifier': {
          const property = this.declaration?.property.toLowerCase().replace(VENDOR_PREFIX_RE, '') ?? null;
          if (node.name.startsWith('--') && this.function?.name === 'var')
            edits.push([start, end, `--${ident(shaper.token(node.name.slice(2)))}`]);
          else if (fontProperty(this)) edits.push([start, end, ident(shaper.fontFamily(node.name, variant))]);
          // A keyframes name and an animation name: one opaque output, so the animation still finds its keyframes.
          else if (
            (this.atrulePrelude && /keyframes$/i.test(this.atrule?.name ?? '')) ||
            ((property === 'animation' || property === 'animation-name') && !cssWord(node.name))
          )
            edits.push([start, end, ident(shaper.token(node.name))]);
          // A word in the value of a property that CSS does not know is text of the source.
          else if (property !== null && !property.startsWith('--') && !cssProperty(property) && !cssWord(node.name))
            edits.push([start, end, ident(shaper.plain(node.name, variant))]);
          break;
        }
        case 'Declaration':
          if (node.property.startsWith('--'))
            edits.push([start, start + node.property.length, `--${ident(shaper.token(node.property.slice(2)))}`]);
          // A property name that CSS does not know (a vendor experiment, a typo) gets the opaque pseudonym; a browser
          // ignores it either way. The vendor prefix stays.
          else if (!cssProperty(node.property)) {
            const prefix = VENDOR_PREFIX_RE.exec(node.property.toLowerCase())?.[0] ?? '';
            const bare = node.property.slice(prefix.length);
            edits.push([start, start + node.property.length, `${prefix}${ident(shaper.token(bare.toLowerCase()))}`]);
          }
          break;
        case 'Raw':
          edits.push([start, end, shaper.cssRaw(node.value, variant)]);
          break;
        default:
          break;
      }
    });
    let out = text;
    for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
      out = out.slice(0, start) + replacement + out.slice(end);
    return out;
  }

  /**
   * CSS that css-tree leaves as raw text (it could not parse it): links get the link rule, quoted strings the plain
   * rule, class names and ids the opaque pseudonym, a hexadecimal colour stays, a CSS word or a known element name
   * stays, and any other word gets the plain rule.
   */
  private cssRaw(text: string, variant: number): string {
    return text.replace(
      /url\s*\(\s*(['"]?)(.*?)\1\s*\)|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([a-z][a-z0-9+.-]*:\/\/[^\s;)'"]+)|#([0-9a-f]{3,8})(?![\w-])|([.#])(-?[A-Za-z_\u0080-￿][\w\u0080-￿-]*)|(-{0,2}[A-Za-z_\u0080-￿][\w\u0080-￿-]*)/gi,
      (
        whole: string,
        quote: string | undefined,
        url: string | undefined,
        dq: string | undefined,
        sq: string | undefined,
        link: string | undefined,
        colour: string | undefined,
        mark: string | undefined,
        name: string | undefined,
        word: string | undefined,
      ) => {
        if (url !== undefined) return `url(${quote ?? ''}${this.link(url)}${quote ?? ''})`;
        if (dq !== undefined) return `"${this.plain(dq, variant)}"`;
        if (sq !== undefined) return `'${this.plain(sq, variant)}'`;
        if (link !== undefined) return this.link(link);
        if (colour !== undefined && [3, 4, 6, 8].includes(colour.length)) return whole;
        if (mark !== undefined && name !== undefined) return `${mark}${this.token(name)}`;
        if (word !== undefined)
          return cssWord(word) || KEPT_ELEMENT_SET.has(word.toLowerCase()) || KEPT_FONT_WORDS.has(word.toLowerCase())
            ? word
            : this.plain(word, variant);
        return colour !== undefined ? `#${this.token(colour)}` : whole;
      },
    );
  }

  html(text: string, variant = 0): string {
    if (text === '') return text;
    const document = /^\s*(<!doctype|<html)/i.test(text);
    const tree = unified().use(rehypeParse, { fragment: !document }).parse(text) as HtmlRoot;
    this.htmlChildren(tree.children, variant, null);
    return unified().use(rehypeStringify).stringify(tree);
  }

  /** `foreign`: the node is inside `<svg>` or `<math>`, whose element names stay. */
  private htmlChildren(children: HtmlContent[], variant: number, parent: string | null, foreign = false): void {
    for (let i = children.length - 1; i >= 0; i--) {
      const node = children[i]!;
      if (node.type === 'comment') children.splice(i, 1);
      else if (node.type === 'text')
        node.value =
          parent === 'style'
            ? this.css(node.value, 'stylesheet', variant)
            : parent === 'script'
              ? ''
              : this.plain(node.value, variant);
      else if (node.type === 'element') {
        const inForeign = foreign || node.tagName === 'svg' || node.tagName === 'math';
        // Style and script text follow their element's own name.
        const own = node.tagName;
        this.htmlElement(node, variant, inForeign);
        this.htmlChildren(node.children, variant, own, inForeign);
        if (node.tagName === 'template' && node.content) this.htmlChildren(node.content.children, variant, null);
      }
    }
  }

  /** An element name that HTML, SVG and MathML do not know gets the opaque pseudonym (see KEPT_ELEMENTS). */
  private elementName(name: string): string {
    return KEPT_ELEMENT_SET.has(name.toLowerCase()) ? name : this.token(name.toLowerCase());
  }

  /** An attribute name that HTML and SVG do not know gets the opaque pseudonym, also in a selector of a style. */
  private attributeName(name: string): string {
    return knownAttribute(name) ? name : this.token(name.toLowerCase());
  }

  private htmlElement(node: HtmlElement, variant: number, foreign = false): void {
    if (!foreign) node.tagName = this.elementName(node.tagName);
    const props = node.properties;
    const tokens = (value: unknown): string | string[] =>
      Array.isArray(value)
        ? value.map((item) => this.token(String(item)))
        : String(value)
            .split(/(\s+)/)
            .map((part) => (/^\s*$/.test(part) ? part : this.token(part)))
            .join('');
    for (const [name, value] of Object.entries(props)) {
      if (DROPPED_PROP_RE.test(name)) {
        delete props[name];
        continue;
      }
      const own = this.attributeName(name);
      if (own !== name) {
        delete props[name];
        props[own] = value;
      }
      this.htmlAttribute(node, props, own, value, variant, tokens);
    }
  }

  /** The value rule of one attribute (see the module comment), by its hast property name. */
  private htmlAttribute(
    node: HtmlElement,
    props: HtmlElement['properties'],
    name: string,
    value: unknown,
    variant: number,
    tokens: (value: unknown) => string | string[],
  ): void {
    if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return;
    if (name === 'style') props[name] = this.css(String(value), 'declarationList', variant);
    else if (name === 'srcSet') props[name] = this.srcset(String(value));
    else if (name === 'className' || name === 'id' || ID_REF_PROPS.has(name)) props[name] = tokens(value);
    else if (name === 'name' && (node.tagName === 'a' || node.tagName === 'map'))
      props[name] = this.token(String(value));
    else if (name === 'face') props[name] = this.fontFace(String(value), variant);
    else if (URL_PROPS.has(name)) props[name] = this.link(String(value));
    else if (KEPT_PROPS.has(name)) return;
    // Text attributes (alt, title, label, aria-label, ...) and unknown ones get the plain rule.
    else
      props[name] = Array.isArray(value)
        ? value.map((item) => this.plain(String(item), variant))
        : this.plain(String(value), variant);
  }

  /**
   * Raw HTML inside Markdown: known element and attribute names stay, unknown ones get the opaque pseudonym (also a
   * bare word inside a tag); text, attribute values and links get their rules.
   */
  htmlSnippet(text: string, variant = 0): string {
    return text.replace(/<!--[\s\S]*?-->|<[^>]*>|[^<]+/g, (part) => {
      if (part.startsWith('<!--')) return '';
      if (!part.startsWith('<')) return this.plain(part, variant);
      const tag = /^<(\/?)([^\s/>]+)([\s\S]*?)(\/?>)$/.exec(part);
      if (!tag) return part;
      const [, close = '', element = '', rest = '', end = ''] = tag;
      const attributes = rest.replace(
        /([^\s"'=<>/`]+)(?:(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
        (whole, name: string, eq?: string, _quoted?: string, dq?: string, sq?: string, bare?: string) => {
          const attr = name.toLowerCase();
          if (/^(data-|on)/.test(attr)) return '';
          const own = this.attributeName(name);
          if (eq === undefined) return own;
          const value = dq ?? sq ?? bare ?? '';
          const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
          const out = (next: string): string => `${own}${eq}${quote}${next}${quote}`;
          if (attr === 'style') return out(this.css(value, 'declarationList', variant));
          if (attr === 'srcset') return out(this.srcset(value));
          if (attr === 'class' || attr === 'id' || attr === 'for' || attr === 'headers')
            return out(value.replace(/\S+/g, (token) => this.token(token)));
          if (attr === 'face') return out(this.fontFace(value, variant));
          if (URL_ATTRS.has(attr)) return out(this.link(value));
          if (KEPT_ATTRS.has(attr)) return whole;
          // Text attributes (alt, title, ...) and unknown ones get the plain rule.
          return out(this.plain(value, variant));
        },
      );
      return `<${close}${this.elementName(element)}${attributes}${end}`;
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Markdown.

  markdown(text: string, variant = 0): string {
    if (text === '') return text;
    const tree = unified().use(remarkParse).use(remarkGfm).parse(text);
    const spans: Array<{ start: number; end: number; out: string }> = [];
    const visit = (node: MarkdownNode): void => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        if (node.type === 'html') {
          spans.push({ start, end, out: this.htmlSnippet(text.slice(start, end), variant) });
          return;
        }
        if (node.type === 'listItem' && typeof node.checked === 'boolean') {
          const box = /^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\])/.exec(text.slice(start, end));
          if (box) {
            const at = start + box[0].length - box[1]!.length;
            spans.push({ start: at, end: at + box[1]!.length, out: box[1]! });
          }
        }
        if (node.type === 'code' && node.lang) {
          const fence = /^[ \t]*(?:`{3,}|~{3,})[ \t]*[^\s`]*/.exec(text.slice(start, end));
          if (fence) spans.push({ start, end: start + fence[0].length, out: fence[0] });
        }
      }
      if ('children' in node) for (const child of node.children) visit(child as MarkdownNode);
    };
    visit(tree);
    spans.sort((a, b) => a.start - b.start);
    let out = '';
    let at = 0;
    for (const span of spans) {
      if (span.start < at) continue;
      out += this.plain(text.slice(at, span.start), variant) + span.out;
      at = span.end;
    }
    return out + this.plain(text.slice(at), variant);
  }

  // -------------------------------------------------------------------------------------------------------------
  // JSON.

  /** JSON keeps its structure and keys; text that is not JSON gets the plain rule. */
  json(text: string, variant = 0): string {
    let parsed: Json;
    try {
      parsed = JSON.parse(text) as Json;
    } catch {
      return this.plain(text, variant);
    }
    if (parsed === null || typeof parsed !== 'object') {
      if (typeof parsed === 'string') return JSON.stringify(this.jsonString(null, parsed, variant));
      return text;
    }
    return JSON.stringify(this.jsonValue(null, parsed, variant));
  }

  private jsonValue(key: string | null, value: Json, variant: number): Json {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return this.jsonNumber(key, value);
    if (typeof value === 'string') return this.jsonString(key, value, variant);
    if (Array.isArray(value)) return value.map((item) => this.jsonValue(key, item, variant));
    const out: { [key: string]: Json } = {};
    for (const [name, item] of Object.entries(value))
      out[this.jsonKey(name, variant)] = this.jsonValue(name, item, variant);
    return out;
  }

  private jsonKey(name: string, variant: number): string {
    if (this.isBriefId(name)) return name;
    if (looksLikeAddress(name) || /^\+?\d[\d ()-]{6,}$/.test(name)) return this.pseudonyms.value('auto', name);
    if (/^[A-Za-z_$][\w$.-]*$/.test(name)) return name;
    return this.plain(name, variant);
  }

  private jsonNumber(key: string | null, value: number): number {
    if (key !== null && TIME_KEYS.test(key)) return this.pseudonyms.time.number(value);
    if (value >= MS_EPOCH[0] && value <= MS_EPOCH[1]) return value + this.pseudonyms.time.offsetMs;
    return value;
  }

  private isBriefId(value: string): boolean {
    return this.keepId ? this.keepId(value) : false;
  }

  private jsonString(key: string | null, value: string, variant: number): string {
    if (value === '') return value;
    const p = this.pseudonyms;
    if (this.isBriefId(value)) return value;
    if (key !== null) {
      if (NAME_KEYS.test(key)) return p.value('name', value);
      if (EMAIL_KEYS.test(key)) return p.value(looksLikeAddress(value.trim()) ? 'email' : 'auto', value);
      if (PHONE_KEYS.test(key)) return p.value('phone', value);
      if (keptJsonValue(key, value)) return value;
      if (URL_KEYS.test(key) && /^[a-z][a-z0-9+.-]*:/i.test(value.trim())) return p.value('url', value);
      if (ID_KEYS.test(key) && !/\s/.test(value)) return p.value('auto', value);
    }
    const time = /^\d{4}-\d{2}-\d{2}|^\d{9,10}\.\d{6}$|^\d{8}(T\d{6}Z?)?$/.test(value) ? p.time.text(value) : null;
    if (time !== null) return time;
    if (/^(RRULE|EXRULE|RDATE|EXDATE|DTSTART)[:;]/.test(value))
      return value.replace(/\d{8}(T\d{6}Z?)?/g, (date) => p.time.text(date) ?? date);
    if (/^([a-z][a-z0-9+.-]*:\/\/|mailto:|tel:)/i.test(value.trim())) return p.value('url', value);
    if (looksLikeAddress(value.trim()) || /^<[^\s<>]+@[^\s<>]+>$/.test(value.trim())) return p.value('auto', value);
    if (/^\+[\d() .-]{6,}$/.test(value.trim())) return p.value('phone', value);
    if (HTML_RE.test(value)) return this.html(value, variant);
    if (/^[\w.:@/+=-]{6,}$/.test(value) && /\d/.test(value)) return p.value('opaque', value);
    return this.plain(value, variant);
  }

  // -------------------------------------------------------------------------------------------------------------
  // File names and paths.

  /** A file name: the plain rule on its stem, and its extension as it is. */
  file(name: string, variant = 0): string {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? '';
    const stem = name.slice(0, name.length - ext.length);
    if (stem === '' || stem.endsWith('.')) return this.plain(name, variant);
    return this.plain(stem, variant) + ext;
  }

  /**
   * A MIME content disposition (`attachment; filename="..."; size=...`): the type and the size stay, the file name
   * parameters (`filename`, `name`, and their RFC 2231 forms with `*`) get the file rule, and any other parameter (the
   * dates of the file, unknown ones) goes.
   */
  disposition(value: string, variant = 0): string {
    const [type = '', ...params] = value.match(/(?:[^;"]|"(?:[^"\\]|\\.)*")+/g) ?? [];
    const out = [/^\s*[A-Za-z][\w.-]*\s*$/.test(type) ? type.trim() : this.plain(type.trim(), variant)];
    for (const param of params) {
      const m = /^\s*([^=\s]+)\s*=\s*(.*?)\s*$/s.exec(param);
      if (!m) continue;
      const [, name = '', raw = ''] = m;
      const lower = name.toLowerCase();
      if (lower === 'size' && /^\d+$/.test(raw)) out.push(`${name}=${raw}`);
      else if (lower === 'filename' || lower === 'name') {
        const quoted = /^"(.*)"$/s.exec(raw);
        out.push(`${name}=${quoted ? `"${this.file(quoted[1]!, variant)}"` : this.file(raw, variant)}`);
      } else if (lower === 'filename*' || lower === 'name*') {
        const parts = /^([^']*)'([^']*)'(.*)$/s.exec(raw);
        if (!parts) continue;
        let decoded: string;
        try {
          decoded = decodeURIComponent(parts[3]!);
        } catch {
          decoded = parts[3]!;
        }
        out.push(`${name}=${parts[1]}'${parts[2]}'${encodeURIComponent(this.file(decoded, variant))}`);
      }
    }
    return out.join('; ');
  }

  /**
   * An Apple Mail mailbox URL (`<scheme>://<authority>/<path>`, src/db/apple/appleMailMailboxUrl.ts). The app finds
   * the Inbox and the Sent, Drafts and Trash mailboxes by the scheme and the path, so the scheme stays and a path that
   * names the Inbox or a role stays as it is: these are closed lists of mailbox names that Mail and the servers give,
   * not names of the user. The authority (an account id) stays when it is an id, else it gets the opaque pseudonym. A
   * folder of the user gets the path rule. A value that is no mailbox URL gets the path rule.
   */
  mailbox(url: string, variant = 0): string {
    const split = splitAppleMailboxUrl(url);
    if (!split) return this.path(url, variant);
    const rest = url.slice(url.indexOf('://') + 3);
    const authority = rest.slice(0, rest.indexOf('/'));
    const scheme = url.slice(0, url.indexOf('://'));
    const keptAuthority = (this.keepId ? this.keepId(authority) : false) || UUID_RE.test(authority);
    const outAuthority = keptAuthority ? authority : this.pseudonyms.value('opaque', authority);
    let decoded: string | null;
    try {
      decoded = decodeURIComponent(split.path).toLowerCase();
    } catch {
      decoded = null;
    }
    const role = decoded === 'inbox' || classifyAppleMailMailbox(url) !== null;
    return `${scheme}://${outAuthority}/${role ? split.path : this.path(split.path, variant)}`;
  }

  /** A relative path: Brief's own ids stay, provider ids and hashes get the opaque pseudonym, names the file rule. */
  path(relativePath: string, variant = 0): string {
    return relativePath
      .split('/')
      .map((part) => {
        if (part === '' || part === '.' || part === '..') return part;
        if (this.keepId ? this.keepId(part) : UUID_RE.test(part)) return part;
        if (UUID_RE.test(part) || /^[0-9a-f]{16,}$/i.test(part) || /^\d+$/.test(part))
          return this.pseudonyms.value('opaque', part);
        return this.file(part, variant);
      })
      .join('/');
  }
}
