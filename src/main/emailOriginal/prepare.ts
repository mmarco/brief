/**
 * Stored email HTML prepared for the original view (native-email-rendering D2, D4, D7). Main runs this before any
 * email markup reaches the renderer; the renderer only puts the result in a script-free `srcdoc` frame.
 *
 *   stored HTML ──▶ rehype-parse ──▶ head <style>s + <body> ──▶ rehype-sanitize (allowlist) ──▶ rewrite ──▶ document
 *
 * The allowlist keeps layout HTML (tables, inline styles, <style> blocks, legacy presentational attributes) and drops
 * scripts, handlers, forms, frames, objects, SVG, base, meta, link and every unsafe URL. The rewrite then:
 *   - replaces each image URL (img src, the background attribute, CSS url()) with a `brief-email-image:` slot from
 *     the caller, so the renderer never sees a remote URL; a held `cid:` part maps to its inline slot;
 *   - removes tracking images without requesting them: declared 2×2 px or smaller, or on the tracker list;
 *   - holds each remote image's slot in data-brief-src, so the reader requests only images the email displays (a
 *     dark-mode or mobile-only copy never), and drops srcset;
 *   - removes @import and @font-face, and makes `prefers-color-scheme: dark` never match, so the email shows the
 *     light design Gmail shows whatever the Mac's appearance is.
 * The document starts with the frame's own CSP, which email content cannot remove or replace.
 */
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import rehypeSanitize, { type Options as SanitizeSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import {
  generate as generateCss,
  parse as parseCss,
  walk as walkCss,
  type CssNode,
  type List,
  type ListItem,
} from 'css-tree';
import type { Element, ElementContent, Root, RootContent } from 'hast';
import { isEmailTracker } from '../../shared/node/emailTrackers';
export { EMAIL_IMAGE_SLOT_ATTRIBUTE } from '../../shared/web/types/content';

/** `data-brief-src` (EMAIL_IMAGE_SLOT_ATTRIBUTE) as a hast property. */
const EMAIL_IMAGE_SLOT_PROPERTY = 'dataBriefSrc';

/** The frame's own policy: images only from its slots (and data: images), inline styles, no fonts from anywhere. */
export const EMAIL_FRAME_CSP =
  "default-src 'none'; img-src brief-email-image: data:; style-src 'unsafe-inline'; font-src data:";

/**
 * The frame's base styles: always the light scheme, the email's own colors on white, sideways scroll inside, and the
 * sans-serif default Gmail and Apple Mail give an email that sets no font of its own.
 */
const BASE_STYLE =
  ':root{color-scheme:light !important}html{background:#fff;overflow-x:auto}' +
  'body{margin:0;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:14px;color:#222}';

export interface PrepareEmailInput {
  html: string;
  /** The slot address for a remote image URL; the caller records the URL behind it. */
  remoteSlot: (url: string) => string;
  /** The slot address for a held inline part by its bare content ID, or null when its bytes are not held. */
  inlineSlot: (contentId: string) => string | null;
}

export interface PreparedEmail {
  html: string;
  /** Content IDs the email shows in place, so the media section does not show them a second time (D12). */
  usedContentIds: string[];
  /** Tracking images removed without a request. */
  blocked: number;
}

const COMMON = [
  'className',
  'id',
  'style',
  'align',
  'vAlign',
  'width',
  'height',
  'bgColor',
  'background',
  'border',
  'dir',
  'lang',
  'title',
  'role',
  'ariaLabel',
  'ariaHidden',
];

const SCHEMA: SanitizeSchema = {
  tagNames: [
    'a',
    'abbr',
    'address',
    'article',
    'aside',
    'b',
    'bdi',
    'bdo',
    'big',
    'blockquote',
    'br',
    'caption',
    'center',
    'cite',
    'code',
    'col',
    'colgroup',
    'dd',
    'del',
    'details',
    'dfn',
    'div',
    'dl',
    'dt',
    'em',
    'figcaption',
    'figure',
    'font',
    'footer',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'header',
    'hr',
    'i',
    'img',
    'ins',
    'kbd',
    'li',
    'main',
    'mark',
    'nav',
    'ol',
    'p',
    'pre',
    'q',
    's',
    'samp',
    'section',
    'small',
    'span',
    'strike',
    'strong',
    'style',
    'sub',
    'summary',
    'sup',
    'table',
    'tbody',
    'td',
    'tfoot',
    'th',
    'thead',
    'time',
    'tr',
    'tt',
    'u',
    'ul',
    'var',
    'wbr',
  ],
  attributes: {
    '*': COMMON,
    a: ['href', 'name'],
    img: ['src', 'alt', 'hSpace', 'vSpace'],
    table: ['cellPadding', 'cellSpacing', 'summary'],
    td: ['colSpan', 'rowSpan', 'noWrap', 'headers', 'scope'],
    th: ['colSpan', 'rowSpan', 'noWrap', 'headers', 'scope'],
    col: ['span'],
    colgroup: ['span'],
    font: ['color', 'face', 'size'],
    ol: ['start', 'type', 'reversed'],
    ul: ['type'],
    li: ['value'],
    hr: ['size', 'noShade'],
    time: ['dateTime'],
  },
  protocols: { href: ['http', 'https', 'mailto', 'tel'], src: ['http', 'https', 'cid', 'data'] },
  strip: [
    'script',
    'noscript',
    'template',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'applet',
    'svg',
    'math',
    'title',
    'textarea',
    'select',
    'button',
    'input',
    'option',
    'audio',
    'video',
    'canvas',
    'portal',
  ],
  clobber: [],
  clobberPrefix: '',
  allowComments: false,
  allowDoctypes: false,
  required: {},
  ancestors: {},
};

const sanitizer = unified().use(rehypeSanitize, SCHEMA);
const stringifier = unified().use(rehypeStringify);

/** `1`, `2px`, `0` — a declared size no visible image has. */
const isTiny = (value: unknown): boolean => /^\s*[0-2](?:\.0+)?\s*(?:px)?\s*$/i.test(String(value ?? 'x'));

function declaresTinySize(img: Element): boolean {
  const props = img.properties;
  if (isTiny(props.width) && isTiny(props.height)) return true;
  const style = typeof props.style === 'string' ? props.style : '';
  const w = /(?:^|;)\s*width\s*:\s*([^;]+)/i.exec(style)?.[1];
  const h = /(?:^|;)\s*height\s*:\s*([^;]+)/i.exec(style)?.[1];
  return w !== undefined && h !== undefined && isTiny(w) && isTiny(h);
}

/** An absolute http(s) URL for an image reference, or null. Protocol-relative URLs are https. */
function remoteUrl(raw: string): string | null {
  const value = raw.trim();
  const absolute = value.startsWith('//') ? `https:${value}` : value;
  try {
    const url = new URL(absolute);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

class Rewriter {
  readonly usedContentIds = new Set<string>();
  blocked = 0;
  constructor(private readonly input: PrepareEmailInput) {}

  /** A CSS or attribute image reference: its slot, or an empty data image for anything else. */
  imageReference(raw: string): string {
    const trimmed = raw.trim();
    if (/^cid:/i.test(trimmed)) return this.inline(trimmed) ?? 'data:,';
    if (/^data:image\//i.test(trimmed)) return trimmed;
    const url = remoteUrl(trimmed);
    if (!url) return 'data:,';
    if (isEmailTracker(url)) {
      this.blocked++;
      return 'data:,';
    }
    return this.input.remoteSlot(url);
  }

  private inline(cid: string): string | null {
    let id: string;
    try {
      id = decodeURIComponent(cid.slice(4)).replace(/^<|>$/g, '');
    } catch {
      return null; // a malformed reference names no part
    }
    const slot = this.input.inlineSlot(id);
    if (slot) this.usedContentIds.add(id);
    return slot;
  }

  /** An <img>: false when it must be removed (a tracker), else its src rewritten in place. */
  img(el: Element): boolean {
    delete el.properties.srcSet;
    const src = typeof el.properties.src === 'string' ? el.properties.src.trim() : '';
    if (/^cid:/i.test(src)) {
      const slot = this.inline(src);
      if (slot) el.properties.src = slot;
      else delete el.properties.src;
      return true;
    }
    if (/^data:image\//i.test(src)) return true;
    const url = remoteUrl(src);
    if (!url) {
      delete el.properties.src;
      return true;
    }
    if (declaresTinySize(el) || isEmailTracker(url)) {
      this.blocked++;
      return false;
    }
    // Deferred: the reader sets `src` only on an image the email displays (EMAIL_IMAGE_SLOT_ATTRIBUTE).
    delete el.properties.src;
    el.properties[EMAIL_IMAGE_SLOT_PROPERTY] = this.input.remoteSlot(url);
    return true;
  }

  /** CSS text: url()s to slots; @import and @font-face out; dark-scheme media never matches. */
  css(text: string, context: 'stylesheet' | 'declarationList'): string | null {
    let ast: CssNode;
    try {
      ast = parseCss(text, { context, parseValue: true, parseAtrulePrelude: false });
    } catch {
      return null;
    }
    walkCss(ast, {
      enter: (node: CssNode, item: ListItem<CssNode>, list: List<CssNode>) => {
        if (node.type === 'Atrule') {
          const name = node.name.toLowerCase();
          if ((name === 'import' || name === 'font-face') && list) {
            list.remove(item);
            return walkCss.skip;
          }
          if (name === 'media' && node.prelude?.type === 'Raw')
            node.prelude.value = node.prelude.value
              .replace(/prefers-color-scheme\s*:\s*dark/gi, 'prefers-color-scheme:brief-light-only')
              // A light-scheme rule always applies: the email shows its light design in either theme.
              .replace(/\(\s*prefers-color-scheme\s*:\s*light\s*\)/gi, '(min-width:0px)');
        }
        if (node.type === 'Url') node.value = this.imageReference(node.value);
        return undefined;
      },
    });
    // css-tree decodes escapes as it regenerates (`\3c/style\3e` becomes `</style>`), and a <style> element's text
    // is written raw: no `<` may come back. `\3c ` is the same character in a CSS string or identifier.
    return generateCss(ast).replace(/</g, '\\3c ');
  }

  /** Every element below `parent`, in place. */
  walk(parent: { children: Array<RootContent | ElementContent> }): void {
    parent.children = parent.children.filter((child) => {
      if (child.type !== 'element') return true;
      if (child.tagName === 'img' && !this.img(child)) return false;
      if (child.tagName === 'style') {
        const text = child.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
        const css = this.css(text, 'stylesheet');
        if (css === null) return false;
        child.children = [{ type: 'text', value: css }];
        return true;
      }
      if (typeof child.properties.style === 'string') {
        const css = this.css(child.properties.style, 'declarationList');
        if (css === null) delete child.properties.style;
        else child.properties.style = css;
      }
      if (typeof child.properties.background === 'string') {
        child.properties.background = this.imageReference(child.properties.background);
      }
      this.walk(child);
      return true;
    });
  }
}

const element = (tagName: string, properties: Element['properties'], children: ElementContent[] = []): Element => ({
  type: 'element',
  tagName,
  properties,
  children,
});

function find(node: Root | Element, tagName: string): Element | null {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (child.tagName === tagName) return child;
    const found = find(child, tagName);
    if (found) return found;
  }
  return null;
}

/** The stored HTML as a complete, sanitized, rewritten document for the original view's frame. */
export function prepareEmailHtml(input: PrepareEmailInput): PreparedEmail {
  const parsed = unified().use(rehypeParse).parse(input.html);
  const head = find(parsed, 'head');
  const body = find(parsed, 'body');
  const headStyles = (head?.children ?? []).filter((c): c is Element => c.type === 'element' && c.tagName === 'style');
  // Sanitized as two wrappers, so the body's own attributes (bgcolor, style) pass the same allowlist.
  const wrapped: Root = {
    type: 'root',
    children: [element('div', {}, headStyles), element('div', body?.properties ?? {}, body?.children ?? [])],
  };
  const clean = sanitizer.runSync(wrapped) as Root;
  const [headWrapper, bodyWrapper] = clean.children.filter((c): c is Element => c.type === 'element');
  const rewriter = new Rewriter(input);
  const styles = { children: (headWrapper?.children ?? []) as ElementContent[] };
  rewriter.walk(styles);
  const bodyElement = element('body', bodyWrapper?.properties ?? {}, bodyWrapper?.children ?? []);
  if (typeof bodyElement.properties.style === 'string') {
    const css = rewriter.css(bodyElement.properties.style, 'declarationList');
    if (css === null) delete bodyElement.properties.style;
    else bodyElement.properties.style = css;
  }
  if (typeof bodyElement.properties.background === 'string')
    bodyElement.properties.background = rewriter.imageReference(bodyElement.properties.background);
  rewriter.walk(bodyElement);
  const document: Root = {
    type: 'root',
    children: [
      { type: 'doctype' },
      element('html', {}, [
        element('head', {}, [
          element('meta', { charSet: 'utf-8' }),
          element('meta', { httpEquiv: ['Content-Security-Policy'], content: EMAIL_FRAME_CSP }),
          element('style', {}, [{ type: 'text', value: BASE_STYLE }]),
          ...(styles.children as ElementContent[]),
        ]),
        bodyElement,
      ]),
    ],
  };
  return {
    html: stringifier.stringify(document),
    usedContentIds: [...rewriter.usedContentIds],
    blocked: rewriter.blocked,
  };
}
