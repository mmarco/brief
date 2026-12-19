/**
 * Plain words for what converting a provider draft would lose (complete-uat-ws08-compose-sending D5, REV-08). The codes
 * come from the shared safe import policy (`importEmailHtml`); a code this map does not know reads as one general phrase.
 */
const LABELS: Readonly<Record<string, string>> = {
  'remote-image': 'remote images',
  'inline-image': 'inline images',
  table: 'tables',
  'custom-style': 'custom styling',
  'active-content': 'scripts or other active content',
  'unsafe-link': "links Brief can't open safely",
  'body-too-large': 'a body too large to edit',
  'document-too-complex': 'layout too complex to edit',
  'invalid-html': "formatting Brief can't read",
  'reply-threading': 'the original reply thread',
};
export const UNKNOWN_LOSS_LABEL = "formatting Brief can't edit";

/** Each loss once, in the order the codes name them. */
export function lossLabels(codes: readonly string[]): string[] {
  const labels: string[] = [];
  for (const code of codes) {
    const label = Object.hasOwn(LABELS, code) ? LABELS[code]! : UNKNOWN_LOSS_LABEL;
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** "a", "a and b", "a, b and c". */
export function lossList(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}
