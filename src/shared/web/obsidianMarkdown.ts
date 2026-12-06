/**
 * The one owner of the Obsidian grammar (add-obsidian-source D94): what the
 * connector, the `markdown` body format and the renderer's viewers all read
 * the same way. Renderer-safe: it imports only npm packages and src/shared/web.
 *
 * Vault-neutral: Markdown (CommonMark + GFM), YAML properties, `[[links]]`,
 * `![[embeds]]`, `#tags` and `%%comments%%`. Plugin syntax stays text; the
 * only plugin notation read is Dataview's inline fields, and only for a note's
 * date (D101). Every scan here is linear: no regex can backtrack over a body
 * (the ReDoS rule of src/shared/node/markdown.ts applies to this module too).
 */
import { unified, type Plugin, type PluggableList } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import {
  fromMarkdown as wikiFromMarkdown,
  syntax as wikiSyntax,
  toMarkdown as wikiToMarkdown,
} from '@flowershow/remark-wiki-link';
import type { Blockquote, Paragraph, PhrasingContent, Root, RootContent, Text } from 'mdast';
import type { Code, Effects, Extension, State, TokenizeContext } from 'micromark-util-types';
import type { BodyDialect } from './sourceBody/bodyDialect';

// ─── Names ──────────────────────────────────────────────────────────────────

/**
 * The key two names match by: NFC and lowercased. Brief folds case, as
 * Obsidian does on macOS's default case-insensitive volumes
 * (gstack-shortcut(dec-obsidian-link-case)).
 */
export function obsidianNameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** A note's name key: its file name without `.md`. */
export function obsidianNoteKey(fileName: string): string {
  return obsidianNameKey(fileName.replace(/\.md$/i, ''));
}

/**
 * The name key a link target resolves by: its last path segment, without
 * `.md` for a note (`Projects/Plan.md` → `plan`); another extension stays
 * (`diagram.png`), since that names a file.
 */
export function obsidianLinkKey(target: string): string {
  const last = target.slice(target.lastIndexOf('/') + 1);
  return obsidianNoteKey(last);
}

// ─── Frontmatter and comments ───────────────────────────────────────────────

/** The longest line any scan here reads, as Dataview's own line scan (32,768 characters). */
export const MAX_SCANNED_LINE = 32_768;

/**
 * A note's leading YAML properties block, as Obsidian reads it: `---` alone on
 * the first line, closed by `---` alone on a later line. `yaml` is the text
 * between (null when there is no block); `body` is everything after it.
 */
export function splitFrontmatter(text: string): { yaml: string | null; body: string } {
  const first = text.startsWith('﻿') ? 1 : 0;
  const open = /^---[ \t]*(\r?\n)/.exec(text.slice(first, first + 8));
  if (!open) return { yaml: null, body: text };
  let at = first + open[0].length;
  const start = at;
  while (at <= text.length) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    const line = text.slice(at, end).replace(/\r$/, '');
    if (line.length <= 8 && /^---[ \t]*$/.test(line)) {
      return { yaml: text.slice(start, at), body: text.slice(Math.min(end + 1, text.length)) };
    }
    at = end + 1;
  }
  return { yaml: null, body: text };
}

/** A fenced code block's opening: up to three spaces, then three or more backticks or tildes. */
function fenceOf(line: string): { char: string; length: number } | null {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  const char = line[i];
  if (char !== '`' && char !== '~') return null;
  let n = 0;
  while (line[i + n] === char) n++;
  if (n < 3) return null;
  // A backtick fence's info string may not hold a backtick.
  if (char === '`' && line.indexOf('`', i + n) >= 0) return null;
  return { char, length: n };
}
function closesFence(line: string, fence: { char: string; length: number }): boolean {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  let n = 0;
  while (line[i + n] === fence.char) n++;
  return n >= fence.length && line.slice(i + n).trim() === '';
}

/**
 * Remove `%%comments%%` outside code, as Obsidian hides them: inline or across
 * lines, and an unclosed `%%` hides the rest of the note. `%%` inside inline
 * code or a fenced block stays text. One pass over the text.
 */
export function stripObsidianComments(text: string): string {
  if (!text.includes('%%')) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let inComment = false;
  let kept = '';
  for (const line of lines) {
    if (!inComment && fence) {
      out.push(line);
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (!inComment) {
      const opened = fenceOf(line);
      if (opened) {
        fence = opened;
        out.push(line);
        continue;
      }
    }
    // Walk the line: inline code spans are copied as they are; `%%` toggles a comment.
    const touched = inComment || line.includes('%%');
    kept = '';
    let i = 0;
    while (i < line.length) {
      if (inComment) {
        const close = line.indexOf('%%', i);
        if (close < 0) {
          i = line.length;
          break;
        }
        inComment = false;
        i = close + 2;
        continue;
      }
      const ch = line[i];
      if (ch === '`') {
        let n = 0;
        while (line[i + n] === '`') n++;
        const run = '`'.repeat(n);
        const end = line.indexOf(run, i + n);
        // An unmatched run is literal text; a matched span is copied whole.
        if (end < 0) {
          kept += run;
          i += n;
          continue;
        }
        kept += line.slice(i, end + n);
        i = end + n;
        continue;
      }
      if (ch === '%' && line[i + 1] === '%') {
        inComment = true;
        i += 2;
        continue;
      }
      kept += ch;
      i++;
    }
    // A line that held only a comment disappears; one with text keeps it.
    if (kept.trim() !== '' || !touched) out.push(kept);
  }
  return out.join('\n');
}

/** The text Content shows and Search and Ask read (D96): no properties block, no comments. */
export function obsidianContentText(text: string): string {
  return stripObsidianComments(splitFrontmatter(text).body);
}

// ─── Parsing: links and embeds ──────────────────────────────────────────────

/** A wikilink or embed as the parser found it, in document order. */
export interface ParsedWikiLink {
  target: string;
  /** `heading` or `^block`, without the `#`. */
  subpath: string | null;
  display: string | null;
  embed: boolean;
}

interface WikiNode {
  type: 'wikiLink' | 'embed';
  value: string;
  data?: { alias?: string; [key: string]: unknown };
}
// mdast's types do not know the plugin's nodes, so they are read through this view.
const isWiki = (node: { type: string }): boolean => node.type === 'wikiLink' || node.type === 'embed';
const wikiNode = (node: Root | RootContent): WikiNode => node as unknown as WikiNode;

/**
 * Split `target#subpath` and clean what the plugin leaves: a table's escaped
 * divider (`[[a\|b]]`) ends the target with a backslash; spaces are trimmed.
 * An embed's size (`|200x300`) is not display text.
 */
export function wikiLinkOf(node: WikiNode): ParsedWikiLink {
  const raw = node.value.replace(/\\$/, '');
  const hash = raw.indexOf('#');
  const target = (hash < 0 ? raw : raw.slice(0, hash)).trim();
  const subpath = hash < 0 ? null : raw.slice(hash + 1).trim() || null;
  const alias = node.data?.alias?.trim();
  const display = alias && !(node.type === 'embed' && /^\d+(x\d+)?$/.test(alias)) ? alias : null;
  return { target, subpath, display, embed: node.type === 'embed' };
}

/** The text a wikilink shows: its display text, else its target as written. */
export function wikiLinkLabel(link: ParsedWikiLink): string {
  if (link.display) return link.display;
  return link.subpath ? `${link.target}#${link.subpath}` : link.target;
}

/**
 * Brief's own rendering of wikilinks and embeds, after the plugin's: a link is
 * a labelled span, an embed a labelled reference. Nothing becomes an image,
 * video, iframe or anchor, so a viewer can never load or navigate to the
 * embedded file (D98). `briefWikilink` numbers them in document order, which
 * is the order the note's body links are stored in (storedWikiLinks), so a
 * live reader can map one to its resolved note (D97, D103).
 */
const remarkBriefWikiLinks: Plugin<[], Root> = () => (tree) => {
  let index = 0;
  const visit = (node: Root | RootContent): void => {
    if (isWiki(node)) {
      const wiki = wikiNode(node);
      const link = wikiLinkOf(wiki);
      const label = wikiLinkLabel(link);
      wiki.data = {
        ...wiki.data,
        hName: 'span',
        // A link to the note itself (`[[#heading]]`) is not stored, so it takes no number.
        hProperties: {
          className: [link.embed ? 'wikiembed' : 'wikilink'],
          ...(link.target ? { briefWikilink: index++ } : {}),
          briefEmbed: link.embed,
        },
        hChildren: [{ type: 'text', value: link.embed ? `Embedded: ${label}` : label }],
      };
      return;
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(tree);
};

/** The longest wikilink attempt read: far past any vault path plus display text. */
const MAX_WIKILINK = 1024;
const LEFT_BRACKET = 91;
const BANG = 33;

/**
 * The plugin's tokenizers, bounded. As published, an attempt swallows every
 * `[` of a run and reads past other `[` to the end of the line, so a body of
 * brackets took ~53 s per 32 KB (quadratic) and every Markdown viewer parses
 * source bodies. Obsidian link targets cannot hold `[`, so an attempt ends at
 * a third `[`, and after MAX_WIKILINK characters: each character is read by
 * at most a couple of attempts. The plugin's own states do all parsing.
 */
function boundedSyntax(): Extension {
  const inner = wikiSyntax() as {
    text: Record<number, { tokenize: (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State }>;
  };
  const guard = (tokenize: (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State) =>
    function (this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
      let read = 0;
      let brackets = 0;
      // Once the attempt settles, the states that follow are the outer
      // tokenizer's, never guarded.
      let settled = false;
      const done =
        (then: State): State =>
        (code: Code) => {
          settled = true;
          return then(code);
        };
      const okDone = done(ok),
        nokDone = done(nok);
      const wrap =
        (state: State): State =>
        (code: Code) => {
          if (code === LEFT_BRACKET && ++brackets > 2) return nokDone(code);
          if (++read > MAX_WIKILINK) return nokDone(code);
          const next = state(code);
          return settled || next === undefined || next === okDone || next === nokDone ? next : wrap(next);
        };
      return wrap(tokenize.call(this, effects, okDone, nokDone));
    };
  return {
    text: {
      [LEFT_BRACKET]: { tokenize: guard(inner.text[LEFT_BRACKET]!.tokenize) },
      [BANG]: { tokenize: guard(inner.text[BANG]!.tokenize) },
    },
  };
}

/**
 * Wikilinks and embeds through the plugin's parser and node builder, with its
 * tokenizers bounded (above), configured for Obsidian: case-insensitive, and
 * no file list, since resolution is Brief's (D97).
 */
const remarkObsidianWikiLinks: Plugin<[], Root> = function () {
  const data = this.data() as {
    micromarkExtensions?: unknown[];
    fromMarkdownExtensions?: unknown[];
    toMarkdownExtensions?: unknown[];
  };
  (data.micromarkExtensions ??= []).push(boundedSyntax());
  (data.fromMarkdownExtensions ??= []).push(
    wikiFromMarkdown({ format: 'shortestPossible', caseInsensitive: true, files: [] }),
  );
  (data.toMarkdownExtensions ??= []).push(wikiToMarkdown());
};

/** The remark plugins every Markdown viewer and preview uses (after remark-parse). */
export const obsidianRemarkPlugins = [remarkGfm, remarkObsidianWikiLinks, remarkBriefWikiLinks];

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkObsidianWikiLinks).use(remarkBriefWikiLinks);

/** Parse Markdown with the shared grammar. Code stays code: nothing inside it is a link or tag. */
export function parseObsidianMarkdown(text: string): Root {
  return parser.runSync(parser.parse(text)) as Root;
}

// ─── Source bodies in a reader (preserve-source-formatting D4, D8) ──────────
//
// These plugins change only `text` nodes and the nodes that hold them. Code,
// inline code and HTML are value nodes, so their text stays as typed. Each
// plugin visits each node once and scans each text value once.

type Parent = Extract<Root | RootContent, { children: unknown }>;

const textNode = (value: string): Text => ({ type: 'text', value });

/** Tell the viewer which element and attributes a node renders as, the way the wikilink plugin does. */
function markForViewer(node: Root | RootContent, hast: { hName?: string; hProperties: Record<string, unknown> }): void {
  const marked = node as { data?: object };
  marked.data = { ...marked.data, ...hast };
}

/** Each node that holds children, children first. Wikilinks and embeds are not entered. */
function eachParent(node: Root | RootContent, act: (parent: Parent) => void): void {
  if (isWiki(node) || !('children' in node)) return;
  for (const child of node.children) eachParent(child, act);
  act(node);
}

/** The children of a parent, replaced in place. Text appears only among phrasing children. */
function setChildren(parent: Parent, children: RootContent[]): void {
  (parent as { children: RootContent[] }).children = children;
}

const LINE_ENDING = /\r\n|\r|\n/;

/** Each newline inside a text node becomes a `break` node. Code is not touched. */
export function remarkSourceLineBreaks(): (tree: Root) => void {
  return (tree) =>
    eachParent(tree, (parent) => {
      if (!parent.children.some((child) => child.type === 'text' && LINE_ENDING.test(child.value))) return;
      const children: RootContent[] = [];
      for (const child of parent.children) {
        if (child.type !== 'text') {
          children.push(child);
          continue;
        }
        child.value.split(LINE_ENDING).forEach((line, index) => {
          if (index > 0) children.push({ type: 'break' });
          if (line) children.push(textNode(line));
        });
      }
      setChildren(parent, children);
    });
}

/** A callout's first line: `[!type]`, then an optional fold sign. The type is bounded, so the scan is too. */
const CALLOUT_MARKER = /^\[!([^\]\s]{1,64})\][+-]?[ \t]*/;

/** The class names a callout part carries; `readableMarkdown` skips the type label. */
const CALLOUT_TYPE_CLASS = 'markdown-callout__type';

/** Split a callout's first paragraph at the end of its first line: the title, then the rest of the text. */
function splitFirstLine(inlines: PhrasingContent[]): { title: PhrasingContent[]; body: PhrasingContent[] } {
  const title: PhrasingContent[] = [];
  for (let index = 0; index < inlines.length; index++) {
    const node = inlines[index]!;
    if (node.type === 'break') return { title, body: inlines.slice(index + 1) };
    if (node.type === 'text') {
      const end = LINE_ENDING.exec(node.value);
      if (end) {
        if (end.index > 0) title.push(textNode(node.value.slice(0, end.index)));
        const rest = node.value.slice(end.index + end[0].length);
        return { title, body: [...(rest ? [textNode(rest)] : []), ...inlines.slice(index + 1)] };
      }
    }
    title.push(node);
  }
  return { title, body: [] };
}

/** A blockquote whose first line is `[!type] Title` becomes a callout. Any other blockquote stays. */
function markCallout(quote: Blockquote): void {
  const [first, ...rest] = quote.children;
  if (first?.type !== 'paragraph') return;
  const [lead, ...inlines] = first.children;
  if (lead?.type !== 'text') return;
  const marker = CALLOUT_MARKER.exec(lead.value);
  if (!marker?.[1]) return;
  const type = marker[1].toLowerCase();
  const { title, body } = splitFirstLine([textNode(lead.value.slice(marker[0].length)), ...inlines]);
  const last = title.at(-1);
  if (last?.type === 'text') {
    last.value = last.value.trimEnd();
    if (!last.value) title.pop();
  }

  const label: Paragraph = { type: 'paragraph', children: [textNode(type.charAt(0).toUpperCase() + type.slice(1))] };
  markForViewer(label, { hProperties: { className: [CALLOUT_TYPE_CLASS] } });
  const children: RootContent[] = [label];
  if (title.length > 0) {
    const heading: Paragraph = { type: 'paragraph', children: title };
    markForViewer(heading, { hProperties: { className: ['markdown-callout__title'] } });
    children.push(heading);
  }
  if (body.length > 0) children.push({ type: 'paragraph', children: body });
  // A loop, not a spread: a spread passes every node as an argument and can overflow the stack.
  for (const block of rest) children.push(block);
  quote.children = children as Blockquote['children'];
  markForViewer(quote, { hName: 'div', hProperties: { className: ['markdown-callout'], dataCallout: type } });
}

/** `> [!type] Title` quotes become callouts. A `+` or `-` after `]` is ignored. Code is not touched. */
export function remarkObsidianCallouts(): (tree: Root) => void {
  return (tree) =>
    eachParent(tree, (parent) => {
      if (parent.type === 'blockquote') markCallout(parent);
    });
}

const isSpace = (char: string | undefined): boolean => char !== undefined && /\s/.test(char);

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
/** The longest character reference this scan skips, `&` to `;`. */
const MAX_REFERENCE = 32;

/**
 * The indexes in a text node's value of each `=` that the source wrote as
 * `\=`. mdast merges an escape into its text node, so only the source tells.
 * The source slice can hold more than the value (a `>` prefix, an indent, an
 * escape, a character reference), so the scan matches the value against it
 * in one forward pass. Null when the slice holds no `\=` or has no position.
 */
function escapedSigns(node: Text, source: string): Set<number> | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  const raw = source.slice(start, end);
  if (!raw.includes('\\=')) return null;
  const value = node.value;
  const escaped = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < raw.length && j < value.length) {
    const char = raw[i]!;
    if (char === '\\' && raw[i + 1] === value[j] && ASCII_PUNCTUATION.test(value[j]!)) {
      if (value[j] === '=') escaped.add(j);
      i += 2;
      j += 1;
      continue;
    }
    if (char === '&') {
      const close = raw.indexOf(';', i + 1);
      const reference = close !== -1 && close - i <= MAX_REFERENCE ? raw.slice(i, close + 1) : '';
      // A decoded reference is one character, or two code units for an astral one.
      if (reference && !value.startsWith(reference, j)) {
        const code = value.charCodeAt(j);
        i = close + 1;
        j += code >= 0xd800 && code <= 0xdbff ? 2 : 1;
        continue;
      }
    }
    if (char === value[j]) j += 1;
    i += 1;
  }
  return escaped;
}

/**
 * One parent's children with each `==text==` pair wrapped in a highlight. A
 * pair can hold other inline nodes. An opener is not followed by a space, a
 * closer is not preceded by one, and a closer takes the nearest opener. An
 * unclosed `==` stays text. Each node moves into a pending highlight once and
 * out of it at most once, so the pass is linear.
 */
function highlightChildren(children: RootContent[], source: string): RootContent[] {
  const out: RootContent[] = [];
  let open: RootContent[] | null = null;
  const push = (node: RootContent): void => void (open ?? out).push(node);
  const dropOpen = (): void => {
    if (open === null) return;
    // A loop, not a spread: a spread passes every node as an argument and can overflow the stack.
    out.push(textNode('=='));
    for (const node of open) out.push(node);
    open = null;
  };
  for (const child of children) {
    if (child.type !== 'text') {
      push(child);
      continue;
    }
    const value = child.value;
    const escaped = escapedSigns(child, source);
    let from = 0;
    for (let at = value.indexOf('=='); at !== -1; at = value.indexOf('==', at + 2)) {
      // An escaped sign is text. The search goes on after it, so `\===x==` still highlights `x`.
      if (escaped?.has(at) || escaped?.has(at + 1)) {
        at = (escaped.has(at + 1) ? at + 2 : at + 1) - 2;
        continue;
      }
      const before = at > from ? value[at - 1] : undefined;
      const lastOpen: RootContent | undefined = open?.at(-1);
      const hasContent = open !== null && (at > from || open.length > 0);
      const closes =
        hasContent && (at > from ? !isSpace(before) : !(lastOpen?.type === 'text' && isSpace(lastOpen.value.at(-1))));
      const opens = !isSpace(value[at + 2]);
      if (!closes && !opens) continue;
      if (at > from) push(textNode(value.slice(from, at)));
      from = at + 2;
      if (closes && open !== null) {
        const mark = { type: 'emphasis', children: open } as PhrasingContent;
        markForViewer(mark, { hName: 'mark', hProperties: { className: ['markdown-highlight'] } });
        out.push(mark);
        open = null;
      } else {
        dropOpen();
        open = [];
      }
    }
    if (from < value.length) push(textNode(value.slice(from)));
  }
  dropOpen();
  return out;
}

/**
 * `==text==` becomes a highlight. Code is not touched. An escaped sign (`\==`)
 * stays text; the check needs the source, so it applies when the processor
 * passes its file. A run of three or more signs is read from the left:
 * `===x===` highlights `=x` and leaves the last `=` as text (a known limit,
 * design D8). This plugin runs before the callout plugin, so every text node
 * it reads still has its source position.
 */
export function remarkObsidianHighlights(): (tree: Root, file?: { value?: unknown }) => void {
  return (tree, file) => {
    const source = typeof file?.value === 'string' ? file.value : '';
    eachParent(tree, (parent) => {
      if (parent.children.some((child) => child.type === 'text' && child.value.includes('==')))
        setChildren(parent, highlightChildren(parent.children, source));
    });
  };
}

const sourceRemarkPlugins: PluggableList = [...obsidianRemarkPlugins, remarkSourceLineBreaks];
const obsidianSourceRemarkPlugins: PluggableList = [
  ...obsidianRemarkPlugins,
  remarkObsidianHighlights,
  remarkObsidianCallouts,
  remarkSourceLineBreaks,
];

/**
 * The remark plugins for a body: no dialect is today's `obsidianRemarkPlugins`
 * (an Ask answer). Any dialect adds source line breaks; `obsidian` also adds
 * callouts and highlights. Each list is one constant, so a viewer re-renders
 * with the same plugins.
 */
export function remarkPluginsFor(dialect?: BodyDialect): PluggableList {
  if (dialect === undefined) return obsidianRemarkPlugins;
  return dialect === 'obsidian' ? obsidianSourceRemarkPlugins : sourceRemarkPlugins;
}

const readableParser = unified().use(remarkParse).use(remarkGfm).use(remarkObsidianWikiLinks).use(remarkBriefWikiLinks);
/** Obsidian text also reads callouts and highlights. Other text keeps those signs as typed. */
const obsidianReadableParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkObsidianWikiLinks)
  .use(remarkBriefWikiLinks)
  .use(remarkObsidianHighlights)
  .use(remarkObsidianCallouts);

const isCalloutLabel = (node: Root | RootContent): boolean => {
  const className = (node.data as { hProperties?: { className?: unknown } } | undefined)?.hProperties?.className;
  return Array.isArray(className) && className.includes(CALLOUT_TYPE_CLASS);
};

/** Every wikilink and embed in a Markdown text, in document order, as the viewer numbers them. */
export function extractWikiLinks(markdown: string): ParsedWikiLink[] {
  const found: ParsedWikiLink[] = [];
  const visit = (node: Root | RootContent): void => {
    if (isWiki(node)) {
      found.push(wikiLinkOf(wikiNode(node)));
      return;
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(parseObsidianMarkdown(markdown));
  return found;
}

/** The body links a note stores: every wikilink except one to the note itself. */
export function storedWikiLinks(links: readonly ParsedWikiLink[]): ParsedWikiLink[] {
  return links.filter((l) => l.target !== '');
}

// ─── Tags ───────────────────────────────────────────────────────────────────

/** A tag's characters: letters, digits, `_`, `-` and `/` for nesting. */
const TAG_CHAR = /[\p{L}\p{N}_\-/]/u;
const NON_NUMERIC = /[^\p{N}/]/u;

/**
 * Inline `#tags` in a text node: `#` at the start or after whitespace, then
 * tag characters, at least one of them not a digit (Obsidian refuses `#123`).
 * A trailing `/` is not part of the tag.
 */
export function tagsInText(text: string): string[] {
  const tags: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '#' || (i > 0 && !/\s/.test(text[i - 1]!))) continue;
    let j = i + 1;
    while (j < text.length && TAG_CHAR.test(text[j]!)) j++;
    let end = j;
    while (end > i + 1 && text[end - 1] === '/') end--; // a loop: `/\/+$/` backtracks on a run of slashes
    const tag = text.slice(i + 1, end);
    if (tag && NON_NUMERIC.test(tag) && !tag.startsWith('/')) tags.push(tag);
    i = j - 1;
  }
  return tags;
}

/** Inline tags of a Markdown text, outside code, links, wikilinks and embeds, in document order. */
export function extractInlineTags(markdown: string): string[] {
  const tags: string[] = [];
  const visit = (node: Root | RootContent): void => {
    if (
      isWiki(node) ||
      node.type === 'link' ||
      node.type === 'linkReference' ||
      node.type === 'code' ||
      node.type === 'inlineCode' ||
      node.type === 'html'
    )
      return;
    if (node.type === 'text') {
      tags.push(...tagsInText((node as Text).value));
      return;
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(parseObsidianMarkdown(markdown));
  return tags;
}

// ─── Dataview inline fields (read only for the note date, D101) ─────────────

export interface InlineField {
  key: string;
  value: string;
}

/** Blank inline code spans, keeping positions, so fields inside code are not read. */
function blankInlineCode(line: string): string {
  if (!line.includes('`')) return line;
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      out += line[i];
      i++;
      continue;
    }
    let n = 0;
    while (line[i + n] === '`') n++;
    const end = line.indexOf('`'.repeat(n), i + n);
    if (end < 0) {
      out += '`'.repeat(n);
      i += n;
      continue;
    }
    out += ' '.repeat(end + n - i);
    i = end + n;
  }
  return out;
}

/** For each opening bracket, the index of its unescaped closing bracket, by one stack pass. */
function matchBrackets(line: string, open: string, close: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === open) stack.push(i);
    else if (ch === close && stack.length) pairs.set(stack.pop()!, i);
  }
  return pairs;
}

const MAX_KEY = 256;
/** A field key: no brackets or colon, not empty; Markdown bold around it is dropped. */
function fieldKey(raw: string): string | null {
  const key = raw
    .trim()
    .replace(/^(\*\*|__)(.*)\1$/, '$2')
    .trim();
  if (!key || key.length > MAX_KEY || /[[\]():]/.test(key)) return null;
  return key;
}
const unescape = (s: string): string => s.replace(/\\([[\]()])/g, '$1');

/** One line's fields: bracketed `[k:: v]` and `(k:: v)` anywhere, then `Key:: value` when the line is one. */
function lineFields(line: string): InlineField[] {
  const found: Array<InlineField & { at: number }> = [];
  for (const [open, close] of [
    ['[', ']'],
    ['(', ')'],
  ] as const) {
    if (!line.includes(open)) continue;
    const pairs = matchBrackets(line, open, close);
    let after = -1;
    for (const [start, end] of [...pairs].sort((a, b) => a[0] - b[0])) {
      if (start < after) continue; // inside a field already read
      const inner = line.slice(start + 1, end);
      const sep = inner.indexOf('::');
      if (sep < 0 || sep > MAX_KEY) continue;
      const key = fieldKey(inner.slice(0, sep));
      if (!key) continue;
      found.push({ key, value: unescape(inner.slice(sep + 2).trim()), at: start });
      after = end;
    }
  }
  // A whole-line field, after an optional list marker or task box. A key never
  // holds a bracket, so a line starting with a bracketed field is not one.
  const body = line.replace(/^\s*(?:[-*+]|\d+[.)])?\s*(?:\[.\]\s+)?/, '');
  const sep = body.indexOf('::');
  if (sep > 0 && sep <= MAX_KEY) {
    const key = fieldKey(body.slice(0, sep));
    if (key) found.push({ key, value: body.slice(sep + 2).trim(), at: 0 });
  }
  return found.sort((a, b) => a.at - b.at).map(({ key, value }) => ({ key, value }));
}

/**
 * Dataview's inline fields in document order: `Key:: value` alone on a line,
 * `[key:: value]` and `(key:: value)` anywhere. Fields inside fenced or inline
 * code are not read, and a line over 32,768 characters or without `::` is
 * skipped, as Dataview's own scan does. Expects the note's content text
 * (no properties block, no comments).
 */
export function extractInlineFields(markdown: string): InlineField[] {
  if (!markdown.includes('::')) return [];
  const fields: InlineField[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const line of markdown.split('\n')) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    const opened = fenceOf(line);
    if (opened) {
      fence = opened;
      continue;
    }
    if (line.length > MAX_SCANNED_LINE || !line.includes('::')) continue;
    fields.push(...lineFields(blankInlineCode(line)));
  }
  return fields;
}

// ─── Readable text (compact previews) ───────────────────────────────────────

/** How `readableMarkdown` reads a text. */
export interface ReadableOptions {
  /** The text is an Obsidian note: a callout shows its title and text, and a highlight its text. */
  obsidian?: boolean;
}

/**
 * A Markdown text as readable prose: no raw HTML, images or URLs, a wikilink
 * as its label and an embed as the name it references. With `obsidian`, a
 * callout shows its title and text, and a highlight its text. Without it,
 * `[!type]` and `==` stay as typed. Every compact preview reads this, so a
 * preview never disagrees with its viewer.
 */
export function readableMarkdown(text: string, options: ReadableOptions = {}): string {
  function read(node: Root | RootContent): string {
    if (isWiki(node)) return wikiLinkLabel(wikiLinkOf(wikiNode(node)));
    if (isCalloutLabel(node)) return '';
    if (node.type === 'html' || node.type === 'image' || node.type === 'imageReference' || node.type === 'definition')
      return '';
    if ('value' in node) return node.value;
    if (node.type === 'break') return ' ';
    if ('children' in node) {
      const separator = ['root', 'list', 'listItem', 'blockquote', 'table', 'tableRow'].includes(node.type) ? ' ' : '';
      return node.children.map((child) => read(child)).join(separator);
    }
    return '';
  }
  const parser = options.obsidian === true ? obsidianReadableParser : readableParser;
  return read(parser.runSync(parser.parse(text), text) as Root)
    .replace(/\s+/g, ' ')
    .trim();
}

// ─── Obsidian's Excluded files (D102) ───────────────────────────────────────

/** Paths longer than this are matched by prefix entries only, never by a user regex. */
export const MAX_REGEX_PATH = 4096;

export interface Exclusions {
  test(path: string): boolean;
  /** Entries skipped because they are not valid regular expressions. */
  invalid: string[];
}

/** The characters Obsidian escapes in a plain Excluded files entry (its `Wd` in obsidian.asar, 1.13.7). */
const OBSIDIAN_ESCAPED = /[.?*+^$[\]\\(){}|-]/g;

/**
 * Obsidian's Excluded files (`userIgnoreFilters`) as one path test, exactly as
 * Obsidian 1.13.7 builds it (`updateUserIgnoreFilters`, user decision
 * 2026-09-28): each entry is trimmed and empty ones skipped; an entry longer
 * than two characters written `/pattern/` becomes `new RegExp(pattern, "i")`;
 * any other entry becomes `new RegExp("^" + escaped entry, "i")`, a
 * case-insensitive prefix with no folder boundary (`Arch` also matches
 * `Archive/…`). Each is tested against the vault-relative path. An entry that
 * is not a valid expression is skipped, as Obsidian skips it. Brief's one
 * addition: a user `/pattern/` is not run on a path over 4,096 characters
 * (gstack-shortcut(dec-obsidian-user-regex)).
 */
export function compileExclusions(filters: readonly string[]): Exclusions {
  const prefixes: RegExp[] = [];
  const patterns: RegExp[] = [];
  const invalid: string[] = [];
  for (const raw of filters) {
    const entry = raw.trim();
    if (entry.length === 0) continue;
    try {
      if (entry.length > 2 && entry.startsWith('/') && entry.endsWith('/'))
        patterns.push(new RegExp(entry.substring(1, entry.length - 1), 'i'));
      else prefixes.push(new RegExp('^' + entry.replace(OBSIDIAN_ESCAPED, '\\$&'), 'i'));
    } catch {
      invalid.push(raw);
    }
  }
  return {
    invalid,
    test(path: string): boolean {
      for (const p of prefixes) if (p.test(path)) return true;
      if (path.length > MAX_REGEX_PATH) return false;
      for (const r of patterns) if (r.test(path)) return true;
      return false;
    },
  };
}
