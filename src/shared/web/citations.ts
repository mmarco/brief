/**
 * `{{cite:ID}}` placeholders — the ONE parser (D52).
 *
 * Ask embeds citations in model-written text, and the renderer turns them into
 * numbered chips. Main validates an answer's ids when the stream ends and the
 * chat view renders chips while text is still arriving, so the one parser
 * lives here.
 *
 * STREAMING: a chunk can cut a placeholder in half. `{{cite:gma` on screen is
 * noise, so splitCitations({streaming: true}) returns the unclosed tail as a
 * `pending` segment that the renderer hides until the rest arrives:
 *
 *   "A says {{cite:content:gmail:1}} and {{cite:conte"
 *    └ text ┘└──────── cite ────────┘└ text ┘└ pending ┘
 *
 * The id is whatever sits between the braces, raw (D37): content ids run to
 * ~100 characters and carry ':', '<', '>' and '@'. Callers match ids against
 * the set they sent; an unknown id renders as plain text.
 */

/** Matches one placeholder, capturing its id. Global: reset lastIndex before use. */
export const CITE_RX = /\{\{cite:([^}]+)\}\}/g;

/** Every `{{cite:ID}}` id in `text`, in order, duplicates included. */
export function extractCitationIds(text: string): string[] {
  const out: string[] = [];
  CITE_RX.lastIndex = 0;
  for (const m of text.matchAll(CITE_RX)) out.push(m[1]!);
  return out;
}

export type CitationSegment =
  | { kind: 'text'; text: string }
  | { kind: 'cite'; id: string }
  /** An unclosed placeholder at the very end of streaming text. Not shown. */
  | { kind: 'pending'; text: string };

/**
 * Split `text` into renderable segments. With `streaming`, an unterminated
 * `{{…` tail becomes a `pending` segment instead of visible text; without it
 * (a finished message) every character is text or a citation.
 */
export function splitCitations(text: string, opts: { streaming?: boolean } = {}): CitationSegment[] {
  const out: CitationSegment[] = [];
  let i = 0;
  CITE_RX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CITE_RX.exec(text)) !== null) {
    if (m.index > i) out.push({ kind: 'text', text: text.slice(i, m.index) });
    out.push({ kind: 'cite', id: m[1]! });
    i = m.index + m[0].length;
  }
  let tail = text.slice(i);
  if (opts.streaming === true && tail.length > 0) {
    const open = openPlaceholderStart(tail);
    if (open !== -1) {
      if (open > 0) out.push({ kind: 'text', text: tail.slice(0, open) });
      out.push({ kind: 'pending', text: tail.slice(open) });
      tail = '';
    }
  }
  if (tail.length > 0) out.push({ kind: 'text', text: tail });
  return out;
}

/**
 * Index where an unterminated placeholder starts in `tail`, or -1.
 *
 * The tail holds no complete placeholder (splitCitations consumed those), so
 * any `{{` in it is unclosed. A single trailing `{` counts too: the next chunk
 * can make it `{{`.
 */
function openPlaceholderStart(tail: string): number {
  const braces = tail.lastIndexOf('{{');
  if (braces !== -1) return braces;
  return tail.endsWith('{') ? tail.length - 1 : -1;
}
