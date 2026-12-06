/**
 * The one entry point for source bodies (preserve-source-formatting D2).
 * Readers and the viewer import from here, not from the files behind it.
 */
import { assertNever } from '../assertNever';
import type { BodyDialect } from './bodyDialect';
import { literalToMarkdown } from './literal';
import { slackBodyToMarkdown } from './slack';
import { whatsappToMarkdown } from './whatsapp';

export { bodyDialect, type BodyDialect, type BodyFormat } from './bodyDialect';
export { replaceSlackEmoji, slackEmoji } from './slackEmoji';

/**
 * Display Markdown for a stored body read in `dialect`. A Markdown or
 * Obsidian body is already Markdown and does not change.
 */
export function sourceBodyMarkdown(text: string, dialect: BodyDialect): string {
  switch (dialect) {
    case 'markdown':
    case 'obsidian':
      return text;
    case 'literal':
      return literalToMarkdown(text);
    case 'whatsapp':
      return whatsappToMarkdown(text);
    case 'slack':
      return slackBodyToMarkdown(text);
    default:
      return assertNever(dialect);
  }
}
