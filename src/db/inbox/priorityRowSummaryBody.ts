import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { createHash } from 'node:crypto';
import type { Nodes } from 'mdast';
import { bodyDialect, sourceBodyMarkdown } from '../../shared/web/sourceBody';
import type { ProvenancedRetrievalRead } from '../source/sourceRetrieval';

/** The maximum source text sent for one priority decision or row summary. */
export const PRIORITY_SUMMARY_TEXT_CHARS = 2400;

const markdownParser = unified().use(remarkParse);

/** Keep authored block boundaries without counting Markdown marks as source text. */
function markdownText(node: Nodes): string {
  if ('value' in node) return node.type === 'html' ? '' : node.type === 'code' ? node.value + '\n' : node.value;
  if (node.type === 'break') return '\n';
  if (!('children' in node)) return '';
  const text = node.children.map((child) => markdownText(child)).join('');
  return node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem' || node.type === 'blockquote'
    ? text + '\n'
    : text;
}

export function plainBody(
  body: string,
  source: Parameters<typeof bodyDialect>[0],
  format: Parameters<typeof bodyDialect>[1],
): string {
  const dialect = bodyDialect(source, format);
  const text = dialect === 'literal' ? body : markdownText(markdownParser.parse(sourceBodyMarkdown(body, dialect)));
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

export function qualifies(body: string): boolean {
  const firstBreak = body.indexOf('\n');
  return firstBreak >= 0 || [...body].length > 120;
}

/** Use the exact text sent to the model for cache reuse across metadata-only source edits. */
export function prioritySummaryBody(read: ProvenancedRetrievalRead): string | null {
  const body = plainBody(read.body, read.source, read.bodyFormat ?? undefined);
  if (!qualifies(body)) return null;
  let bounded = body.slice(0, PRIORITY_SUMMARY_TEXT_CHARS);
  if (/[\uD800-\uDBFF]$/.test(bounded)) bounded = bounded.slice(0, -1);
  return bounded.trimEnd();
}

export function prioritySummaryVersion(read: ProvenancedRetrievalRead): string {
  return (
    read.version?.versionId ??
    createHash('sha256')
      .update(JSON.stringify([read.revision, read.body]))
      .digest('hex')
  );
}

export function prioritySummaryBodyDigest(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}
