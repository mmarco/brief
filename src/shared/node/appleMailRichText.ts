import rehypeParse from 'rehype-parse';
import { unified } from 'unified';

type Result = { kind: 'normalized'; html: string } | { kind: 'unrecognized' };

interface HtmlNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HtmlNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const MAX_BODY_CHARS = 1_048_576;
const MAX_NODES = 50_000;
const UNRECOGNIZED: Result = { kind: 'unrecognized' };
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
const UNSAFE_ELEMENTS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'template',
  'base',
  'meta',
  'link',
]);
const BODY_STYLE = {
  'overflow-wrap': 'break-word',
  '-webkit-nbsp-mode': 'space',
  'line-break': 'after-white-space',
};
const QUOTE_STYLE = {
  'border-left-style': 'none',
  color: 'inherit',
  padding: 'inherit',
  margin: 'inherit',
};

function styleMatches(value: unknown, expected: Record<string, string>): boolean {
  if (typeof value !== 'string') return false;
  const declarations = value
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  if (declarations.length !== Object.keys(expected).length) return false;
  const seen = new Set<string>();
  for (const declaration of declarations) {
    const match = /^(-?[a-z-]+)\s*:\s*([a-z-]+(?:\s*!important)?)$/.exec(declaration);
    if (!match || seen.has(match[1]!) || expected[match[1]!] !== match[2]!.replace(/\s+/g, ' ')) return false;
    seen.add(match[1]!);
  }
  return true;
}

function exactProperties(node: HtmlNode, expected: Record<string, unknown>): boolean {
  const properties = node.properties ?? {};
  const keys = Object.keys(properties);
  if (keys.length !== Object.keys(expected).length) return false;
  return keys.every((key) => {
    const actual = properties[key];
    const wanted = expected[key];
    return key === 'style'
      ? styleMatches(actual, wanted as Record<string, string>)
      : Array.isArray(wanted)
        ? Array.isArray(actual) &&
          actual.length === wanted.length &&
          actual.every((item, index) => item === wanted[index])
        : actual === wanted;
  });
}

function elementsOnly(node: HtmlNode): HtmlNode[] | null {
  const elements: HtmlNode[] = [];
  for (const child of node.children ?? []) {
    if (child.type === 'text' && !child.value?.trim()) continue;
    if (child.type !== 'element') return null;
    elements.push(child);
  }
  return elements;
}

function sourceIsExplicit(node: HtmlNode, html: string): boolean {
  if (node.type !== 'element' || !node.tagName) return true;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined || start < 0 || end > html.length || end <= start) return false;
  const source = html.slice(start, end);
  const tag = node.tagName;
  if (!new RegExp(`^<${tag}(?=[\\s/>])`, 'i').test(source)) return false;
  return VOID_ELEMENTS.has(tag) || new RegExp(`</${tag}\\s*>$`, 'i').test(source);
}

/** Recognize only Mail's observed native-generated outer quotation envelope. Raw MIME remains authoritative elsewhere. */
export function normalizeAppleMailGeneratedWrapper(html: string): Result {
  if (html.length > MAX_BODY_CHARS || !html.trim()) return UNRECOGNIZED;
  const messages: Array<{ ruleId?: string }> = [];
  let root: HtmlNode;
  try {
    root = unified().use(rehypeParse, { emitParseErrors: true }).parse({ value: html, messages }) as HtmlNode;
  } catch {
    return UNRECOGNIZED;
  }
  if (messages.some((message) => message.ruleId !== 'missing-doctype')) return UNRECOGNIZED;

  const nodes: HtmlNode[] = [root];
  let count = 0;
  while (nodes.length) {
    const node = nodes.pop()!;
    if (++count > MAX_NODES || node.type === 'comment' || node.type === 'doctype') return UNRECOGNIZED;
    if (node.type === 'element') {
      if (!node.tagName || UNSAFE_ELEMENTS.has(node.tagName) || !sourceIsExplicit(node, html)) return UNRECOGNIZED;
      if (Object.keys(node.properties ?? {}).some((key) => /^on[A-Z]/.test(key))) return UNRECOGNIZED;
    }
    if (node.children) for (const child of node.children) nodes.push(child);
  }

  const top = elementsOnly(root);
  if (!top || top.length !== 1) return UNRECOGNIZED;
  const document = top[0]!;
  if (document.tagName !== 'html' || !exactProperties(document, { ariaLabel: 'message body' })) return UNRECOGNIZED;
  const documentChildren = elementsOnly(document);
  if (!documentChildren || documentChildren.length !== 2) return UNRECOGNIZED;
  const [head, body] = documentChildren;
  if (head?.tagName !== 'head' || !exactProperties(head, {}) || elementsOnly(head)?.length !== 0) return UNRECOGNIZED;
  if (body?.tagName !== 'body' || !exactProperties(body, { dir: 'auto', style: BODY_STYLE })) return UNRECOGNIZED;
  const bodyChildren = elementsOnly(body);
  if (!bodyChildren || bodyChildren.length !== 2) return UNRECOGNIZED;
  const [spacer, wrapper] = bodyChildren;
  if (spacer?.tagName !== 'div' || !exactProperties(spacer, { className: ['Apple-Mail-URLShareUserContentTopClass'] }))
    return UNRECOGNIZED;
  const spacerChildren = elementsOnly(spacer);
  if (
    !spacerChildren ||
    spacerChildren.length !== 1 ||
    spacerChildren[0]?.tagName !== 'br' ||
    !exactProperties(spacerChildren[0], {})
  )
    return UNRECOGNIZED;
  if (
    wrapper?.tagName !== 'div' ||
    !exactProperties(wrapper, {
      className: ['Apple-Mail-URLShareWrapperClass'],
      style: { position: 'relative !important' },
    })
  )
    return UNRECOGNIZED;
  const wrapperChildren = elementsOnly(wrapper);
  if (!wrapperChildren || wrapperChildren.length !== 1) return UNRECOGNIZED;
  const quote = wrapperChildren[0]!;
  if (quote.tagName !== 'blockquote' || !exactProperties(quote, { type: 'cite', style: QUOTE_STYLE }))
    return UNRECOGNIZED;

  const start = quote.position?.start.offset;
  const end = quote.position?.end.offset;
  if (start === undefined || end === undefined) return UNRECOGNIZED;
  const opening = /^<blockquote\b[^>]*>/i.exec(html.slice(start));
  const closing = /<\/blockquote\s*>$/i.exec(html.slice(start, end));
  if (!opening || !closing) return UNRECOGNIZED;
  const innerStart = start + opening[0].length;
  const innerEnd = end - closing[0].length;
  if (innerStart > innerEnd) return UNRECOGNIZED;
  return { kind: 'normalized', html: html.slice(innerStart, innerEnd) };
}
