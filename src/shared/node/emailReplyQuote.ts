import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';
import remarkStringify from 'remark-stringify';
import type { Nodes, Root, Text, Paragraph } from 'mdast';
import { EMAIL_BODY_MAX_CHARACTERS } from '../web/emailCompose';
import { emailMarkdownIssue } from '../web/emailMarkdownPolicy';
import { renderEmailMarkdown } from './emailMarkup';

export type EmailReplyQuoteResult = { kind: 'ok'; markdown: string } | { kind: 'unsupported'; reasons: string[] };

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMdx).use(remarkStringify);
const text = (value: string): Text => ({ type: 'text', value });
const paragraph = (value: string): Paragraph => ({ type: 'paragraph', children: [text(value)] });
const refused = (reason: string): EmailReplyQuoteResult => ({ kind: 'unsupported', reasons: [reason] });

function tooComplex(root: Root, addedDepth = 0, addedNodes = 0): boolean {
  const pending = [{ node: root as Nodes, depth: addedDepth }];
  let count = addedNodes;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (++count > 50_000 || depth > 128) return true;
    if ('children' in node) for (const child of node.children) pending.push({ node: child, depth: depth + 1 });
  }
  return false;
}

function imageLabel(alt: string | null | undefined): string {
  const clean = (alt ?? '')
    .replace(/[\p{Cc}\p{Cf}\u034f\ufff9-\ufffc]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const points = Array.from(clean);
  const label = points.length > 160 ? points.slice(0, 159).join('') + '…' : clean;
  return label ? `[Image omitted: ${label}]` : '[Image omitted]';
}

/** Prepare source-owned text only. The original and user-authored draft are never rewritten. */
export function prepareEmailReplyQuote(markdown: string): EmailReplyQuoteResult {
  if (markdown.length > EMAIL_BODY_MAX_CHARACTERS) return refused('body-too-large');
  let root: Root;
  try {
    root = processor.parse(markdown);
  } catch (error) {
    if (error instanceof RangeError) return refused('document-too-complex');
    root = {
      type: 'root',
      children: [
        paragraph('[Quoted formatting unavailable; original shown as text.]'),
        { type: 'code', value: markdown },
      ],
    };
    return serialize(root);
  }
  if (tooComplex(root)) return refused('document-too-complex');
  const definitions = new Map<string, string>();
  const pending: Nodes[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'definition') definitions.set(node.identifier, node.url);
    if ('children' in node) pending.push(...node.children);
  }
  let changed = false;
  function convert(node: Nodes, inline: boolean): Nodes[] {
    const marker = (value: string): Nodes => (inline ? text(value) : paragraph(value));
    if (node.type === 'image' || node.type === 'imageReference') {
      changed = true;
      return [marker(imageLabel(node.alt))];
    }
    if (node.type === 'definition') return [];
    if (node.type === 'code' || node.type === 'inlineCode') return [node];
    if (node.type === 'linkReference') {
      const url = definitions.get(node.identifier);
      if (url !== undefined) return convert({ type: 'link', url, children: node.children }, inline);
      changed = true;
      return [...node.children.flatMap((child) => convert(child, true)), text(' [Link omitted]')];
    }
    const issue = emailMarkdownIssue(node);
    if (issue === 'unsafe-link' && node.type === 'link') {
      changed = true;
      return [...node.children.flatMap((child) => convert(child, true)), text(' [Link omitted]')];
    }
    if (issue === 'unsupported-syntax') {
      changed = true;
      if ('children' in node) {
        return [
          ...(inline ? [text(' ')] : []),
          marker('[Unsupported formatting omitted]'),
          ...(inline ? [text(' ')] : []),
          ...node.children.flatMap((child) => convert(child, inline)),
          ...(inline ? [text(' ')] : []),
        ];
      }
      return [marker(inline ? ' [Unsupported content omitted] ' : '[Unsupported content omitted]')];
    }
    if ('children' in node) {
      const childInline = [
        'paragraph',
        'heading',
        'strong',
        'emphasis',
        'delete',
        'link',
        'tableCell',
        'mdxJsxTextElement',
      ].includes(node.type);
      const children = node.children.flatMap((child) => convert(child, childInline));
      if (node.type === 'listItem' && node.checked != null) {
        changed = true;
        const label = node.checked ? '[Checked task] ' : '[Unchecked task] ';
        const first = children[0];
        if (first?.type === 'paragraph') first.children.unshift(text(label));
        else children.unshift(paragraph(label));
        return [{ ...node, checked: null, children: children as typeof node.children }];
      }
      // Only supported containers reach here; the converter preserves their block/inline context.
      return [{ ...node, children } as Nodes];
    }
    return [node];
  }
  const converted = convert(root, false)[0] as Root;
  if (changed) converted.children.unshift(paragraph('[Quoted content simplified for this reply.]'));
  return serialize(converted);
}

function serialize(root: Root): EmailReplyQuoteResult {
  try {
    if (tooComplex(root, 1, 1)) return refused('document-too-complex');
    const markdown = processor.stringify(root).trimEnd();
    if (markdown.length > EMAIL_BODY_MAX_CHARACTERS) return refused('body-too-large');
    const rendered = renderEmailMarkdown(markdown);
    return rendered.kind === 'ok' ? { kind: 'ok', markdown } : rendered;
  } catch {
    return refused('invalid-syntax');
  }
}
