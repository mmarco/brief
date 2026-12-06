/**
 * The one rule for calendar notes and descriptions that may be HTML. Google
 * and Outlook invites write their description as HTML; Apple Calendar notes
 * are usually plain. Both calendar sources (the Apple Calendar mapper and the
 * Google Calendar source mapper) classify through this module so they cannot
 * drift. Every regex is bounded on purpose: the input is sender-controlled.
 */
import { toMarkdown } from './markdown.js';

/** A bounded look for common tags decides; plain notes, even with a stray `<`, stay as written. */
export const HTML_NOTES =
  /<\/?(?:a|b|body|br|div|em|font|h[1-6]|html|i|img|li|ol|p|span|strong|style|table|td|tr|u|ul)\b[^<>]{0,300}>/i;
/** Markup that carries its own line breaks. */
export const HTML_LINE_BREAKS = /<(?:br|div|h[1-6]|li|p|tr)\b/i;

/**
 * The stored body format of a description: `html` when it carries markup with
 * its own line structure, so converting it as HTML keeps its lines; `text`
 * otherwise. A plain description with only an inline tag stays `text`, since
 * converting it as HTML would fold its line breaks.
 */
export function calendarNotesFormat(notes: string): 'html' | 'text' {
  return HTML_NOTES.test(notes) && HTML_LINE_BREAKS.test(notes) ? 'html' : 'text';
}

/** Notes as Markdown for a rendered body: HTML converted, plain lines kept as written. */
export function calendarNotesText(notes: string): string {
  if (!HTML_NOTES.test(notes)) return notes;
  if (HTML_LINE_BREAKS.test(notes)) return toMarkdown(notes, { format: 'html' });
  // Plain notes with an inline link or a bold word: convert only the lines that
  // carry markup, so turndown neither folds the line breaks nor escapes plain lines.
  return notes
    .split(/\r?\n/)
    .map((line) => (HTML_NOTES.test(line) ? toMarkdown(line, { format: 'html' }) : line))
    .join('\n');
}
