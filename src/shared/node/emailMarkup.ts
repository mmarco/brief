import { createHash } from 'node:crypto';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';
import remarkRehype from 'remark-rehype';
import rehypeSanitize from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import type { Root as MarkdownRoot, Nodes as MarkdownNode } from 'mdast';
import type { Root as HtmlRoot, Nodes as HtmlNode } from 'hast';
import { EMAIL_BODY_MAX_CHARACTERS } from '../web/emailCompose';
import { emailMarkdownIssue } from '../web/emailMarkdownPolicy';
export { importEmailHtml } from './markdown';
export type { EmailImportResult } from './markdown';

export type EmailRenderResult =
  { kind: 'ok'; html: string; text: string; semanticFingerprint: string } | { kind: 'unsupported'; reasons: string[] };

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMdx);
const output = unified()
  .use(remarkRehype)
  .use(rehypeSanitize, {
    tagNames: [
      'p',
      'br',
      'strong',
      'em',
      'del',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'ul',
      'ol',
      'li',
      'blockquote',
      'pre',
      'code',
      'a',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'hr',
    ],
    attributes: { a: ['href', 'title'], ol: ['start'], th: ['align'], td: ['align'] },
    protocols: { href: ['https', 'http', 'mailto'] },
  })
  .use(rehypeStringify);
const emailStyles: Readonly<Record<string, string>> = {
  p: 'margin:0 0 12px',
  blockquote: 'margin:0 0 12px;padding-left:12px;border-left:2px solid #cccccc',
  pre: 'white-space:pre-wrap;overflow-wrap:anywhere',
  table: 'border-collapse:collapse',
};

function children(node: MarkdownNode): MarkdownNode[] {
  return 'children' in node ? node.children : [];
}

function unsupportedReasons(root: MarkdownRoot): string[] {
  const reasons = new Set<string>();
  const pending: Array<{ node: MarkdownNode; depth: number }> = [{ node: root, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 50_000 || item.depth > 128) return ['document-too-complex'];
    const issue = emailMarkdownIssue(item.node);
    if (issue) reasons.add(issue);
    for (const child of children(item.node)) pending.push({ node: child, depth: item.depth + 1 });
  }
  return [...reasons];
}

function plainText(root: MarkdownRoot): string {
  const definitions = new Map<string, string>();
  for (const node of root.children) if (node.type === 'definition') definitions.set(node.identifier, node.url);
  const render = (node: MarkdownNode): string => {
    if (node.type === 'code') return node.value + '\n\n';
    if ('value' in node) return node.value;
    const parts = children(node).map(render);
    switch (node.type) {
      case 'definition':
        return '';
      case 'break':
        return '\n';
      case 'thematicBreak':
        return '\n---\n';
      case 'link':
        return `${parts.join('')} (${node.url})`;
      case 'linkReference':
        return `${parts.join('')} (${definitions.get(node.identifier) ?? node.identifier})`;
      case 'tableRow':
        return parts.map((part) => part.trim()).join('\t') + '\n';
      case 'table':
        return parts.join('') + '\n';
      case 'list':
        return (
          parts.map((part, i) => `${node.ordered ? (node.start ?? 1) + i + '.' : '-'} ${part.trim()}`).join('\n') +
          '\n\n'
        );
      case 'paragraph':
      case 'heading':
        return parts.join('') + '\n\n';
      case 'blockquote':
        return (
          parts
            .join('')
            .trim()
            .split('\n')
            .map((line) => '> ' + line)
            .join('\n') + '\n\n'
        );
      default:
        return parts.join('');
    }
  };
  return render(root).trim();
}

/** Runs in the owned markup thread in production; never evaluates MDX or fetches resources. */
export function renderEmailMarkdown(markdown: string): EmailRenderResult {
  if (markdown.length > EMAIL_BODY_MAX_CHARACTERS) return { kind: 'unsupported', reasons: ['body-too-large'] };
  try {
    const tree = parser.parse(markdown);
    const reasons = unsupportedReasons(tree);
    if (reasons.length) return { kind: 'unsupported', reasons };
    const htmlTree = output.runSync(tree) as HtmlRoot;
    const pending: HtmlNode[] = [htmlTree];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === 'element' && emailStyles[node.tagName]) node.properties.style = emailStyles[node.tagName];
      if ('children' in node) pending.push(...node.children);
    }
    const html = output.stringify(htmlTree);
    const text = plainText(tree);
    return {
      kind: 'ok',
      html,
      text,
      semanticFingerprint: createHash('sha256')
        .update(JSON.stringify([html, text]))
        .digest('hex'),
    };
  } catch {
    return { kind: 'unsupported', reasons: ['invalid-syntax'] };
  }
}
