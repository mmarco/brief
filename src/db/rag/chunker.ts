/**
 * Paragraph-aware text chunking with overlap: a line-for-line port of
 * sqlite-rag-mcp `chunker.py` (see UPSTREAM.md). Lengths count code points, as
 * Python's `len` does.
 */

// upstream: chunker.py:8
const APPROX_CHARS_PER_TOKEN = 4;
// upstream: config.py:37 (SQLITE_RAG_CHUNK_TOKENS default)
export const CHUNK_TOKENS = 800;
// upstream: config.py:41 (SQLITE_RAG_CHUNK_OVERLAP default)
export const CHUNK_OVERLAP_TOKENS = 100;

const length = (s: string): number => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};
/** Python `s[-n:]` over code points (n > 0). */
function tail(s: string, n: number): string {
  const points = Array.from(s);
  return points.slice(Math.max(0, points.length - n)).join('');
}

/**
 * Split `text` into overlapping chunks, respecting paragraph breaks. Token
 * counts are approximated as chars / 4.
 */
export function split(
  text: string,
  chunkTokens: number = CHUNK_TOKENS,
  overlapTokens: number = CHUNK_OVERLAP_TOKENS,
): string[] {
  // upstream: chunker.py:19-24
  const maxChars = chunkTokens * APPROX_CHARS_PER_TOKEN;
  const overlapChars = overlapTokens * APPROX_CHARS_PER_TOKEN;
  // upstream: chunker.py:26 (re.split(r"\n{2,}", text))
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let buffer = '';
  for (const raw of paragraphs) {
    const para = raw.trim();
    if (!para) continue;
    // upstream: chunker.py:34-39
    if (length(buffer) + length(para) + 2 > maxChars && buffer) {
      chunks.push(buffer.trim());
      // Carry the tail of the previous chunk forward as overlap.
      buffer = overlapChars ? tail(buffer, overlapChars) + '\n\n' + para : para;
    } else {
      buffer = buffer + (buffer ? '\n\n' : '') + para;
    }
  }
  if (buffer.trim()) chunks.push(buffer.trim());
  return chunks;
}
