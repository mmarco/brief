/** Formatting markers a composer inserts as plain draft text. Pure: callers own the field and its selection. */
export type MarkerDialect = 'slack' | 'whatsapp';
export type ComposerMark = 'bold' | 'italic' | 'strike' | 'code' | 'block' | 'quote' | 'link';

type WrapMark = Exclude<ComposerMark, 'quote' | 'link'>;
const wrappers: Record<MarkerDialect, Partial<Record<WrapMark, string>>> = {
  slack: { bold: '*', italic: '_', strike: '~', code: '`', block: '```' },
  whatsapp: { bold: '*', italic: '_', strike: '~', block: '```' },
};

export function insertMarkers(
  body: string,
  start: number,
  end: number,
  mark: ComposerMark,
  dialect: MarkerDialect,
): { body: string; caret: number } {
  const selected = body.slice(start, end);
  let insertion: string, caret: number;
  if (mark === 'quote' || mark === 'link') {
    if (dialect !== 'slack') throw new RangeError(`${dialect} has no ${mark} marker`);
    insertion =
      mark === 'link'
        ? selected || 'https://'
        : selected
          ? selected
              .split('\n')
              .map((line) => `> ${line}`)
              .join('\n')
          : '> ';
    caret = start + insertion.length;
  } else {
    const delimiter = wrappers[dialect][mark];
    if (!delimiter) throw new RangeError(`${dialect} has no ${mark} marker`);
    insertion = `${delimiter}${selected}${delimiter}`;
    caret = start + delimiter.length + selected.length + (selected ? delimiter.length : 0);
  }
  return { body: body.slice(0, start) + insertion + body.slice(end), caret };
}
