/**
 * A mail image that the reader draws in place rather than lists as a file, such as a signature logo
 * (native-email-rendering D12): an `image/*` part with a Content-ID, whatever its Content-Disposition or Outlook
 * `isInline`. This is the reader's own rule: `emailOriginalReads` takes every part with a Content-ID as an inline part
 * (Outlook: a `file` part), and `emailImages`' `inlineSlot` draws only an image. Every other part counts: an
 * inline-disposition PDF, or a part that Gmail sends with its data inline. The body's own `cid:` references are not
 * read: a set statement never reads message bodies.
 */
export const cidImageSql = (a: string): string =>
  `(lower(coalesce(${a}.mime_type,'')) LIKE 'image/%' AND coalesce(${a}.content_id,'')<>'')`;

export const mailBodyOrInlineSql = `(a.body_format IS NOT NULL OR ${cidImageSql('a')})`;
export const outlookInlineImageSql = `(a.kind='file' AND ${cidImageSql('a')})`;

export const OUTLOOK_PREVIEW_PREFIX = 'Outlook preview - ';
/** Only local presentation uses the published preview name. Keep the source attachment row unchanged. */
export function outlookCopySql(job: 'd' | 's') {
  const localName = `substr(${job}.relative_path,length(${job}.account_id)+2)`;
  const preview = `(a.kind='item' AND ${job}.state='downloaded' AND ${job}.fingerprint=a.fingerprint
    AND ${localName} GLOB '${OUTLOOK_PREVIEW_PREFIX}*.txt')`;
  return {
    name: `CASE WHEN ${preview} THEN ${localName} ELSE a.filename END`,
    mime: `CASE WHEN ${preview} THEN 'text/plain' ELSE a.mime_type END`,
    size: `CASE WHEN ${preview} THEN ${job}.byte_count ELSE a.declared_size END`,
  };
}
