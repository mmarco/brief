export interface EmailMarkdownNodeShape {
  type: string;
  url?: string | undefined;
  checked?: boolean | null | undefined;
}

export type EmailMarkdownIssue = 'unsupported-syntax' | 'unsafe-link' | 'task-list';

const supported = new Set([
  'root',
  'paragraph',
  'text',
  'heading',
  'strong',
  'emphasis',
  'delete',
  'list',
  'listItem',
  'blockquote',
  'inlineCode',
  'code',
  'link',
  'linkReference',
  'definition',
  'break',
  'thematicBreak',
  'table',
  'tableRow',
  'tableCell',
]);

export function emailMarkdownIssue(node: EmailMarkdownNodeShape): EmailMarkdownIssue | null {
  if (!supported.has(node.type)) return 'unsupported-syntax';
  if (node.url !== undefined && !/^(?:https?:|mailto:)/i.test(node.url)) return 'unsafe-link';
  if (node.type === 'listItem' && node.checked != null) return 'task-list';
  return null;
}
