/**
 * HTML → Markdown conversion. THE single place in Brief where markup
 * becomes text.
 *
 * `content.body` keeps the raw source (HTML for Apple Mail / Gmail) for
 * fidelity and re-derivation. `content.body_md` holds the output of this
 * module, and `body_md` is what FTS5 indexes, what the UI renders, what
 * gets written to the `.md` files qmd indexes, and what eventually lands
 * in an LLM prompt. It must therefore NEVER carry live markup.
 *
 * Pipeline
 * ────────
 *
 *   format:'html'
 *   ┌──────────┐   ┌───────────────┐   ┌──────────┐   ┌─────────┐   ┌───────────┐
 *   │ raw HTML │──▶│ remove        │──▶│ turndown │──▶│ defang  │──▶│ normalize │──▶ body_md
 *   │          │   │ script/style/ │   │ (CommonM │   │ residual│   │ invisibles│
 *   │          │   │ svg/iframe/…  │   │  ark)    │   │ markup  │   │ + spacing │
 *   └──────────┘   │ + 1×1 pixels  │   └────┬─────┘   └─────────┘   └───────────┘
 *                  │ + unsafe URLs │        │ throws?        ▲
 *                  └───────────────┘        ▼                │
 *                                      ┌──────────────┐      │
 *                                      │ stripTags    │──────┘
 *                                      │ fallback     │
 *                                      └──────────────┘
 *
 *   format:'markdown' (an Obsidian note's file text): its leading YAML
 *                    properties block and its %%comments%% outside code are
 *                    removed (src/shared/web/obsidianMarkdown.ts), then the
 *                    text path.
 *
 *   format:'text'   (Apple Notes decoded text, iMessage message text —
 *                    already plain, so turndown is SKIPPED to avoid
 *                    escaping literal `*`, `_`, `#` in ordinary prose)
 *   ┌──────────┐                                   ┌─────────┐   ┌───────────┐
 *   │ raw text │──────────────────────────────────▶│ defang  │──▶│ normalize │──▶ body_md
 *   └──────────┘                                   └─────────┘   └───────────┘
 *
 * A `text` body is literal: this module does not escape it, so the stored
 * text that search and Ask read holds no escape characters. Readers convert
 * it at display time through `src/shared/web/sourceBody/`
 * (`sourceBodyMarkdown`, preserve-source-formatting D1, D5 and D6). Plain
 * text shows every character as typed. A WhatsApp or Slack body also shows
 * that source's own marks. The stored text does not change.
 *
 * Everything here is pure and dependency-light: turndown swaps its
 * server-side DOM (`@mixmark-io/domino`) for the native `DOMParser` via
 * its package.json `browser` field, so this module imports cleanly into
 * BOTH the main process and the renderer bundle.
 */

import TurndownService from 'turndown';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import rehypeStringify from 'rehype-stringify';
import type { Root as HtmlRoot, Element as HtmlElement, RootContent as HtmlContent } from 'hast';
import { obsidianContentText } from '../web/obsidianMarkdown';
import { EMAIL_BODY_MAX_CHARACTERS } from '../web/emailCompose';

/** Source shape of the body being converted. */
export type MarkdownFormat = 'html' | 'text' | 'markdown';

export interface ToMarkdownOptions {
  readonly format: MarkdownFormat;
}

/**
 * Test seam. `exactOptionalPropertyTypes` requires the explicit
 * `| undefined` rather than a bare optional callback (TS2375).
 */
export interface MarkdownDeps {
  readonly convertHtml?: ((html: string) => string) | undefined;
}

/**
 * Elements whose text content is never body content. turndown has no
 * default rule for any of these, so `.remove()` reaches them.
 *
 *   - script/style/noscript : turndown does NOT drop these by default —
 *     their text content lands in the output verbatim.
 *   - head/meta/link/base   : document plumbing.
 *   - title                 : turndown parses input inside an
 *     `<x-turndown>` wrapper, so a `<title>` is re-parented out of
 *     `<head>` and survives removing `head` alone. Name it explicitly.
 *   - svg                   : decorative in mail/notes, and the classic
 *     carrier for nested `<script>`/`<style>`.
 *   - iframe/object/embed/applet : embedded active content.
 *   - template              : inert markup that is not rendered content.
 */
const REMOVED_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'noscript',
  'head',
  'meta',
  'link',
  'base',
  'title',
  'svg',
  'iframe',
  'object',
  'embed',
  'applet',
  'template',
]);

/**
 * Minimal structural view of a DOM element. Declared locally so this
 * module never names a DOM lib type — `src/shared/**` is compiled by
 * tsconfig.node.json, whose `lib` is ES2022 with no DOM.
 */
interface MarkupNode {
  readonly nodeName: string;
  getAttribute(name: string): string | null;
  readonly style?: { readonly width?: string; readonly height?: string } | undefined;
}

/** URL schemes that must never survive into a rendered/indexed link. */
const UNSAFE_URL = /^\s*(?:javascript|vbscript|data|file|blob)\s*:/i;

export function isUnsafeUrl(url: string | null): boolean {
  if (url === null) return false;
  // Strip the invisible characters an attacker can hide inside a scheme
  // (`java\u0000script:`) before testing it.
  return UNSAFE_URL.test(url.replace(/[\u0000-\u0020]/g, ''));
}

/** `1`, `0`, `1px`, `0px` — the dimensions of a tracking beacon. */
function isPixelDimension(value: string | null | undefined): boolean {
  if (value === undefined || value === null) return false;
  return /^\s*[01](?:\.0+)?\s*(?:px)?\s*$/i.test(value);
}

/**
 * A 1×1 (or 0×0) image is a tracking beacon, not content. Left alone it
 * contributes `![](https://track.example/open?id=…)` to the Markdown —
 * a useless token sink in an LLM prompt and a spurious FTS term.
 */
function isTrackingPixel(node: MarkupNode): boolean {
  if (node.nodeName !== 'IMG') return false;
  const width = node.getAttribute('width');
  const height = node.getAttribute('height');
  if (isPixelDimension(width) && isPixelDimension(height)) return true;
  const style = node.style;
  if (style !== undefined && isPixelDimension(style.width) && isPixelDimension(style.height)) {
    return true;
  }
  return false;
}

/**
 * An element the sender hid from display (native-email-rendering D10): preheaders, spacers, dark-mode copies and
 * mobile-only copies of visible content. `font-size:0` (inline-block layout cells) and `mso-hide:all` (hidden in
 * Outlook desktop only) hold visible content, so neither counts.
 */
export function isHiddenElement(node: MarkupNode): boolean {
  if (node.getAttribute('hidden') !== null) return true;
  const style = node.getAttribute('style');
  if (!style) return false;
  if (/(?:^|;)\s*display\s*:\s*none\b/i.test(style) || /(?:^|;)\s*visibility\s*:\s*hidden\b/i.test(style)) return true;
  return (
    /(?:^|;)\s*max-height\s*:\s*0(?:px)?\s*(?:!important\s*)?(?:;|$)/i.test(style) &&
    /(?:^|;)\s*overflow\s*:\s*hidden\b/i.test(style)
  );
}

function asMarkupNode(node: unknown): MarkupNode {
  return node as MarkupNode;
}

function createService(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '_',
    strongDelimiter: '**',
    linkStyle: 'inlined',
    // turndown's default `br` is two trailing spaces, which the
    // per-line trailing-whitespace trim below would strip anyway.
    // Emit a bare newline so `<br>`-heavy mail keeps its line breaks.
    br: '',
  });

  // A function filter (rather than the tag-name array) keeps this free of
  // the `keyof HTMLElementTagNameMap` union that @types/turndown uses —
  // which excludes `svg` — and matches SVG's lowercase namespaced names.
  service.remove((node) => REMOVED_TAGS.has(asMarkupNode(node).nodeName.toLowerCase()));

  // `.remove()` is only consulted for nodes that match NO rule. IMG and A
  // both have built-in CommonMark rules, so they must be intercepted with
  // `addRule` (which unshifts ahead of the defaults) instead.
  service.addRule('briefHiddenElement', {
    filter: (node) => isHiddenElement(asMarkupNode(node)),
    replacement: () => '',
  });

  service.addRule('briefTrackingPixel', {
    filter: (node) => isTrackingPixel(asMarkupNode(node)),
    replacement: () => '',
  });

  service.addRule('briefUnsafeImage', {
    filter: (node) => {
      const el = asMarkupNode(node);
      return el.nodeName === 'IMG' && isUnsafeUrl(el.getAttribute('src'));
    },
    // Keep the alt text (real content), drop the dangerous URL.
    replacement: (_content, node) => asMarkupNode(node).getAttribute('alt') ?? '',
  });

  service.addRule('briefUnsafeLink', {
    filter: (node) => {
      const el = asMarkupNode(node);
      return el.nodeName === 'A' && isUnsafeUrl(el.getAttribute('href'));
    },
    // Degrade to the link text so `[click](javascript:…)` never renders
    // as a live link downstream.
    replacement: (content) => content,
  });

  return service;
}

/**
 * Built ONCE. Backfill runs this over an entire mailbox; constructing a
 * TurndownService per message would re-register every CommonMark rule
 * for every row.
 */
const service = createService();

/**
 * Markup that must not survive in a form a renderer could interpret.
 *
 * turndown does not escape `<`, so HTML arriving entity-encoded
 * (`&lt;script&gt;alert(1)&lt;/script&gt;`) is decoded by the parser and
 * emitted as a raw-looking `<script>alert(1)</script>` — live-looking markup
 * in `body_md` and in every `.md` file we write.
 *
 * These patterns hit tag OPENERS only, never tag-plus-content pairs. The
 * difference matters: this corpus is a software person's notes and mail, so
 * `<script>` and `<iframe>` appear constantly as subject matter. Deleting a
 * matched tag silently ate them —
 *
 *   "put the <script> tag before </body>"  ->  "put the  tag before </body>"
 *   "```html\n<script src=app.js></script>\n```"  ->  "```html\n\n```"
 *
 * — which is data loss disguised as a security control. Escaping the angle
 * brackets is lossless AND safe: `&lt;script&gt;` cannot be parsed as a tag by
 * anything downstream, and every character of the author's text survives into
 * the index, the file, and the UI.
 *
 * Narrow on purpose: dangerous tag names, event-handler attributes and
 * executable schemes only, so ordinary prose containing `<` (`if x < y`,
 * `a <-> b`, `The <div> element`) is left completely untouched.
 */
/*
 * The attribute spans are `[^<>]`, never `[^>]`. A raw `<` cannot appear
 * inside a tag, so excluding it costs no matches — and it is the difference
 * between linear and quadratic. With `[^>]`, input that opens tags but never
 * closes one (`<a<a<a<a…`, which any sender can put in a plain-text mail)
 * makes every `<` a start position whose `[^>]*` scans to end of input:
 *
 *        len      [^>]*        [^<>]*
 *     16,000     181 ms        0.2 ms
 *     64,000   2,907 ms        0.3 ms
 *    256,000  46,631 ms        1.2 ms
 *
 * `defangDangerousMarkup` runs each pattern to a fixed point, so the `[^>]`
 * form let one email wedge the backfill worker indefinitely.
 */
const DANGEROUS_MARKUP: readonly RegExp[] = [
  /<\s*\/?\s*(?:script|style|noscript|iframe|object|embed|applet|template|svg|meta|link|base)\b[^<>]*>/gi,
  // Any tag carrying an inline event handler (`onerror=`, `onload=`, …).
  /<\s*[a-zA-Z][^<>]*\son[a-z]+\s*=[^<>]*>/gi,
  // Any tag whose attributes smuggle an executable scheme.
  /<\s*[a-zA-Z][^<>]*(?:javascript|vbscript)\s*:[^<>]*>/gi,
];

/**
 * Neutralize a matched tag by escaping its angle brackets, keeping the text.
 * `<script src=x>` becomes `&lt;script src=x&gt;`.
 */
function escapeTag(match: string): string {
  return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function defangDangerousMarkup(input: string): string {
  let out = input;
  for (const pattern of DANGEROUS_MARKUP) {
    // Run to a fixed point: neutralizing an outer tag can reveal a nested
    // one (`<scr<script>ipt>`). Escaping shrinks the set of `<` characters
    // that can still start a tag, so this always terminates; the guard is
    // belt-and-braces.
    let previous: string;
    let guard = 0;
    do {
      previous = out;
      out = out.replace(pattern, escapeTag);
      guard += 1;
    } while (out !== previous && guard < 10);
  }
  return out;
}

/**
 * Invisible characters that pollute an FTS index and burn LLM tokens
 * without rendering anything.
 *
 * Deliberately NOT stripped:
 *   - U+200D ZWJ and U+FE00–U+FE0F variation selectors, which compose
 *     emoji (ZWJ family sequences, heart + VS16). iMessage bodies
 *     are full of them.
 */
const INVISIBLE_CHARS =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\uFEFF\uFFF9-\uFFFC]/g;

/** C0/C1 controls except tab and newline (carriage returns are folded first). */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** Exotic spaces (NBSP, en/em/thin/ideographic) → a plain space. */
const EXOTIC_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * Remove everything invisible, so what the defang patterns see is what a
 * parser would see.
 *
 * ORDER IS LOAD-BEARING: this must run BEFORE `defangDangerousMarkup`, never
 * after. A zero-width space inside a tag name does not match the defang
 * patterns, so defang-then-strip reassembles live markup out of text that
 * was just declared safe:
 *
 *   "<scr​ipt>alert(1)</scr​ipt>"
 *      defang (no match) -> strip -> "<script>alert(1)</script>"   LIVE
 *      strip -> defang            -> "&lt;script&gt;alert(1)…"     inert
 *
 * The same trick works on `on​error=` and `java\u0001script:`. Any
 * sender can put an invisible character in a mail they send you.
 */
/**
 * Hard ceiling on a single body, in characters.
 *
 * Nothing legitimate comes close: the largest note in the reference store
 * decoded to 133,959 characters and Gmail bodies average ~19 KB, so 4 M is
 * ~30× the biggest real document seen. It exists so that conversion work
 * stays bounded no matter what a sender attaches, and it is defence in
 * depth rather than the primary fix — the quadratic backtracking that made
 * body size dangerous is gone (see DANGEROUS_MARKUP).
 */
const MAX_BODY_CHARS = 4_000_000;

/** Truncate at the ceiling, marking the cut so it is never mistaken for
 *  the sender's own text. */
function clampBody(input: string): string {
  if (input.length <= MAX_BODY_CHARS) return input;
  return `${input.slice(0, MAX_BODY_CHARS)}\n\n[Brief: body truncated at ${MAX_BODY_CHARS} characters]`;
}

function stripInvisible(input: string): string {
  return (
    input
      // 1. One newline convention.
      .replace(/\r\n?/g, '\n')
      // 2. Drop the invisible padding marketing mail is built from —
      //    soft hyphens, U+034F, zero-width spaces, BOM, and U+FFFC
      //    (object replacement, left behind by inline attachments).
      .replace(INVISIBLE_CHARS, '')
      .replace(CONTROL_CHARS, '')
      // 3. NBSP-style spacing becomes real spacing.
      .replace(EXOTIC_SPACES, ' ')
  );
}

/**
 * Make converted output safe and tidy for the index, the UI, and the
 * prompt. Applied to BOTH formats.
 *
 * Kept as the composition of both halves so existing callers and tests keep
 * the same behavior; `toMarkdown` uses the halves separately so the strip
 * can precede the defang.
 */
export function normalizeMarkdown(input: string): string {
  return tidySpacing(stripInvisible(input));
}

function tidySpacing(input: string): string {
  return (
    input
      // 4. Stripping the padding above leaves long runs of spaces
      //    ("Sale\u034F \u034F \u034F \u034F now"). Collapse runs of 3+ that FOLLOW visible
      //    text: leading indentation (code blocks, nested lists) and the
      //    conventional double space after a period both survive.
      .replace(/(\S)[ \t]{3,}/g, '$1 ')
      // 5. No trailing whitespace on any line.
      .replace(/[ \t]+$/gm, '')
      // 6. At most one blank line between blocks.
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

const BASIC_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

function decodeBasicEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    if (body.startsWith('#')) {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return BASIC_ENTITIES.get(body.toLowerCase()) ?? match;
  });
}

/**
 * Last-resort extraction used when turndown throws. Produces plain text
 * rather than Markdown — losing formatting beats losing the body, and
 * beats propagating an exception into the middle of a mailbox backfill.
 *
 * Exported for tests. Reaching it through `toMarkdown` means making turndown
 * throw, which takes a deeply nested document and therefore depends on the
 * host's stack limit — it overflows under tsx and does NOT under vitest. A
 * guard on this function's own cost must not be a test of the runner's stack
 * size.
 */
export function stripTagsFallback(input: string): string {
  // EVERY tag scan below is `[^<>]`, never `[^>]` — see DANGEROUS_MARKUP for
  // the full reasoning. It applies with extra force here, because this
  // function only ever runs on input that already broke turndown. Measured
  // on the pinned turndown: `'<div>'.repeat(5000)` throws RangeError, so a
  // sender picks this path at will, and `[^>]` on the resulting body cost
  // 191ms at 16KB, 3,051ms at 64KB and 48,869ms at 256KB against 0.1/0.3/1.1ms
  // for `[^<>]`. clampBody's 4,000,000-char ceiling turns that into hours of
  // wedged backfill worker for one message.
  const withoutActiveContent = input.replace(
    /<\s*(script|style|noscript|iframe|object|embed|applet|template|svg|head)\b[^<>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ' ',
  );
  const withBreaks = withoutActiveContent
    .replace(/<\s*br\b[^<>]*>/gi, '\n')
    .replace(/<\s*\/\s*(?:p|div|tr|li|h[1-6]|blockquote|table)\s*>/gi, '\n');
  const withoutTags = withBreaks.replace(/<[^<>]*>/g, '');
  // Decode first, THEN defang: `&lt;script&gt;` decodes to real markup
  // that the defang pass must still catch.
  return defangDangerousMarkup(decodeBasicEntities(withoutTags));
}

/**
 * Convert a connector body to the Markdown stored in `content.body_md`.
 *
 * Never throws: a malformed, empty, null-ish, or enormous input always
 * yields a string.
 *
 * @param input Raw body. HTML for Apple Mail / Gmail; already-plain text
 *              for Apple Notes and iMessage.
 * @param opts  `format: 'html'` runs turndown; `format: 'text'` skips it
 *              so plain prose is not Markdown-escaped.
 * @param deps  Test seam for forcing the conversion failure path.
 */
export function toMarkdown(input: string, opts: ToMarkdownOptions, deps: MarkdownDeps = {}): string {
  // Defensive: connectors hand us whatever the source had, including
  // NULL columns and undefined JSON fields.
  if (typeof input !== 'string' || input.length === 0) return '';

  // Strip BEFORE defanging (see stripInvisible), and bound the input so a
  // pathological body cannot monopolize the backfill worker.
  const source = stripInvisible(clampBody(input));

  if (opts.format === 'text') {
    return tidySpacing(defangDangerousMarkup(source));
  }
  // An Obsidian note (D96): without its leading properties block and its
  // %%comments%% (the one grammar owner's rule), then the text path. The
  // removal runs BEFORE the defang, for the reason stripInvisible does:
  // removing a comment after it could join `<scr%%x%%ipt>` into live markup.
  if (opts.format === 'markdown') {
    return tidySpacing(defangDangerousMarkup(obsidianContentText(source)));
  }

  const convert = deps.convertHtml ?? ((html: string): string => service.turndown(html));

  let converted: string;
  try {
    converted = convert(source);
    if (typeof converted !== 'string') converted = stripTagsFallback(source);
  } catch {
    // turndown throws on non-Element inputs and can blow the stack on
    // pathologically nested markup. Degrade, never propagate.
    try {
      converted = stripTagsFallback(source);
    } catch {
      return '';
    }
  }

  // turndown emits the text content of the source, which can reintroduce
  // invisibles that were inside HTML text nodes — strip again before the
  // defang for the same reason as above.
  return tidySpacing(defangDangerousMarkup(stripInvisible(converted)));
}

export interface EmailImportResult {
  markdown: string;
  lossyFeatures: string[];
}

/** Compose-only inspection; ordinary Content normalization above is unchanged. */
export function importEmailHtml(html: string): EmailImportResult {
  if (html.length > EMAIL_BODY_MAX_CHARACTERS) return { markdown: '', lossyFeatures: ['body-too-large'] };
  const features = new Set<string>();
  try {
    const processor = unified().use(rehypeParse, { fragment: true }).use(rehypeStringify);
    const root = processor.parse(html) as HtmlRoot;
    const pending: Array<HtmlRoot | HtmlElement> = [root];
    let count = 0;
    while (pending.length) {
      const parent = pending.pop()!;
      const kept: HtmlContent[] = [];
      for (const node of parent.children) {
        if (++count > 50_000) return { markdown: '', lossyFeatures: ['document-too-complex'] };
        if (node.type !== 'element') {
          kept.push(node);
          continue;
        }
        if (REMOVED_TAGS.has(node.tagName)) {
          features.add('active-content');
          continue;
        }
        if (node.tagName === 'img') {
          features.add(String(node.properties.src ?? '').startsWith('cid:') ? 'inline-image' : 'remote-image');
          kept.push({ type: 'text', value: String(node.properties.alt ?? '') });
          continue;
        }
        if (node.tagName === 'table') features.add('table');
        if (node.properties.style) features.add('custom-style');
        if (node.tagName === 'a' && !/^(?:https?:|mailto:)/i.test(String(node.properties.href ?? ''))) {
          features.add('unsafe-link');
          delete node.properties.href;
        }
        for (const key of Object.keys(node.properties))
          if (/^on/i.test(key)) {
            features.add('active-content');
            delete node.properties[key];
          }
        kept.push(node);
        pending.push(node);
      }
      parent.children = kept;
    }
    return { markdown: toMarkdown(processor.stringify(root), { format: 'html' }), lossyFeatures: [...features] };
  } catch {
    return { markdown: '', lossyFeatures: ['invalid-html'] };
  }
}

/**
 * The longest a list preview ever needs to be. Matches the cap the iMessage
 * connector already used, so the one source that produced good previews
 * before this helper existed keeps producing byte-identical ones.
 */
export const MAX_PREVIEW_CHARS = 280;

/**
 * Flatten markdown into the single line a list row shows.
 *
 * WHY THIS EXISTS: three of the four connectors derived `preview` from their
 * source's own snippet field, and two of those snippets turned out not to
 * exist. Measured on the live index before this landed:
 *
 *   gmail       5875 of 5875 rows had preview === title  (100%)
 *   apple-mail     7 of 8                                 (88%)
 *
 * Gmail's case is a regression this branch introduced: `gog gmail messages
 * search --full` returns no `snippet` field, so `decodeSnippet` got undefined
 * and the mapper fell back to the subject. Apple Mail's is older and
 * structural — `summaries` is Apple's lazy render cache for the message list,
 * populated for 38 of 920 messages on the probed machine. Both rendered the
 * subject line twice in every list: once as the title, once as the preview.
 *
 * Now that `body_md` holds the real text, the body is a better preview source
 * than any snippet field, and deriving it centrally means a future connector
 * cannot reintroduce the bug by forgetting to set one.
 *
 * This strips markdown SYNTAX, not content: a heading keeps its words, a link
 * keeps its label, a fenced block keeps its code. Truncation lands on a word
 * boundary when one is near the cap, because cutting mid-word reads as data
 * corruption rather than as elision.
 */
export function previewFromMarkdown(md: string, maxChars: number = MAX_PREVIEW_CHARS): string {
  // Bound the input BEFORE the regex chain. The function returns at most
  // `maxChars`, so nothing past a short prefix can affect the result — and an
  // unbounded scan over a 4 MB body (clampBody's ceiling) is the difference
  // between microseconds and hours. Also 25x faster on the largest real body.
  const head = md.length > maxChars * 16 ? md.slice(0, maxChars * 16) : md;
  const flat = head
    // Fence markers and their info strings; the code inside is real content.
    .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, ' ')
    // Images carry no readable text once flattened; links keep their label.
    .replace(/!\[[^\][]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\][]*)\]\([^)]*\)/g, '$1')
    // Leading block syntax: ATX heading, blockquote, list bullet.
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, ' ')
    // Table cell separators, including the interior ones — a flattened row
    // reads as prose, and a leading-pipe-only strip leaves "a | b |" behind.
    .replace(/\|/g, ' ')
    // Setext underlines and horizontal rules are pure decoration.
    .replace(/^ {0,3}(?:[-=]{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
    // Turndown escapes markdown metacharacters in prose (`foo\_bar`, `2\*3`,
    // `1\.`). Strip the escape first: dropping the metacharacter while leaving
    // its backslash turns foo_bar@x.com into foo\bar@x.com, and the two sources
    // this function exists for are exactly the HTML ones that go through
    // turndown.
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    // Re-run the image and link strips AFTER the unescape. The unescape can
    // hand back syntax the first pass already went looking for: a sender who
    // writes `\\[label\\]\\(javascript:…\\)` gets `[label](javascript:…)` back,
    // live markdown in a field whose whole job is to be flat text. It cannot
    // rebuild what the DEFANGER removed — that emits &lt;/&gt; entities and
    // this only unescapes backslashes — but leaving link syntax in a preview
    // contradicts the contract one line above, and today the only thing
    // making it harmless is that every preview sink is a React text child.
    .replace(/!\[[^\][]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\][]*)\]\([^)]*\)/g, '$1')
    // Emphasis and inline-code markers wrap text that should survive — but
    // only strip a marker that actually PAIRS. A blanket /[*_`~]/ strip also
    // eats literal characters out of prose: AWS_ACCESS_KEY_ID became
    // AWSACCESSKEYID, and plain-text sources (iMessage, Notes) never go
    // through turndown, so nothing had escaped those underscores first.
    // Every class below is negated, so each is linear — see the bracket-flood
    // test for why that matters here.
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    // CommonMark does not treat intraword `_` as emphasis, which is exactly
    // what protects snake_case identifiers and __init__.py here.
    // The closing marker must be followed by whitespace or end-of-string, not
    // merely a non-word character. CommonMark would call `__init__.py`
    // emphasis; in a message body it is a filename far more often, and a
    // stray underscore left in a preview beats a mangled path.
    .replace(/(^|[^\w\\])__([^_\n]+)__(?=\s|$)/g, '$1$2')
    .replace(/(^|[^\w\\])_([^_\n]+)_(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= maxChars) return flat;
  const cut = flat.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  // Only honor the word boundary if it is actually near the end; a long
  // unbroken token (a URL, a base64 blob) has no usable boundary at all.
  return (lastSpace > maxChars * 0.8 ? cut.slice(0, lastSpace) : cut).trimEnd();
}
