/**
 * The one rule that names how a stored source body must be read
 * (preserve-source-formatting D2). Readers pass the dialect to the viewer,
 * and `sourceBodyMarkdown` turns the stored text into display Markdown.
 */
import { assertNever } from '../assertNever';
import type { ContentSource } from '../types/content';

/** How a body is stored: converted from HTML, plain text, or Markdown. */
export type BodyFormat = 'html' | 'text' | 'markdown';

/**
 * How a viewer reads a body:
 * - `markdown`: standard Markdown (a body stored from HTML).
 * - `literal`: plain text, shown exactly as typed.
 * - `whatsapp`, `slack`, `obsidian`: that source's own marks.
 */
export type BodyDialect = 'markdown' | 'literal' | 'whatsapp' | 'slack' | 'obsidian';

/** The format a body has when its reader cannot name one. */
function defaultFormat(source: ContentSource): BodyFormat {
  switch (source) {
    // These sources store plain text only.
    case 'imessage':
    case 'apple-notes':
    case 'google-drive':
    case 'apple-contacts':
    case 'google-contacts':
      return 'text';
    // Mail and calendars store HTML and plain bodies. A saved copy made
    // before the copy recorded its format keeps the Markdown reading.
    case 'gmail':
    case 'apple-mail':
    case 'outlook-mail':
    case 'google-calendar':
    case 'apple-calendar':
    case 'outlook':
    case 'teams':
    case 'notion':
    case 'confluence':
    case 'dropbox':
    case 'onedrive':
    case 'outlook-calendar':
    case 'meeting-transcript':
      return 'markdown';
    // These sources have their own dialect for every format.
    case 'whatsapp':
    case 'slack':
    case 'obsidian':
      return 'text';
    default:
      return assertNever(source);
  }
}

/** The dialect of a body of `source` stored in `bodyFormat` (unknown: `undefined`). */
export function bodyDialect(source: ContentSource, bodyFormat: BodyFormat | undefined): BodyDialect {
  if (source === 'whatsapp' || source === 'slack' || source === 'obsidian') return source;
  return (bodyFormat ?? defaultFormat(source)) === 'text' ? 'literal' : 'markdown';
}
