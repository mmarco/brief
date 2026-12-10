/**
 * The stored-MIME fidelity check of iCloud Mail (add-browser-session-sources task 10.4, spec email-compose "Apple Mail
 * composition uses the iCloud Mail session"). A save is good only when the message that iCloud Mail stores keeps what
 * Brief meant to save: the visible text, the named links, the supported formatting, the quotation structure and the
 * exact files. A successful page answer alone never proves a save.
 *
 * The check compares features of the HTML, not the HTML text: iCloud Mail may wrap the body or change attribute order,
 * which a reader does not see.
 */
export interface FidelityInput {
  html: string;
  files: ReadonlyArray<{ name: string; size: number; sha256: string }>;
}

/** The features that the check compares, by name. A failure names the features that differ, never their values. */
export type FidelityFeature = 'text' | 'links' | 'formatting' | 'quotes' | 'files';

export interface FidelityResult {
  ok: boolean;
  failed: FidelityFeature[];
}

/** The formatting that the composer writes and a reader sees. */
const FORMAT_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'code', 'pre',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tr', 'td', 'th', 'hr',
]); // prettier-ignore
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const decode = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#')
      return String.fromCodePoint(
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
      );
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
const normal = (text: string): string => decode(text).replace(/\s+/g, ' ').trim();

/** The body of a full HTML document, or the HTML itself. Head, style and script never show. */
function bodyOf(html: string): string {
  const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html)?.[1] ?? html;
  return body.replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '');
}

export function htmlFeatures(html: string): {
  text: string;
  links: string[];
  formatting: string[];
  quotes: number[];
} {
  const body = bodyOf(html);
  const links: string[] = [];
  const formatting: Record<string, number> = {};
  const quotes: number[] = [];
  let depth = 0;
  for (const match of body.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const closing = match[1] === '/';
    const tag = match[2]!.toLowerCase();
    if (tag === 'blockquote') {
      if (closing) depth = Math.max(0, depth - 1);
      else quotes.push(++depth);
    }
    if (closing) continue;
    if (tag === 'a') {
      const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[3] ?? '');
      if (href) links.push(decode(href[2] ?? href[3] ?? href[4] ?? '').trim());
    }
    if (FORMAT_TAGS.has(tag)) {
      const key = tag === 'strong' ? 'b' : tag === 'em' ? 'i' : tag;
      formatting[key] = (formatting[key] ?? 0) + 1;
    }
  }
  const text = normal(
    body
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  );
  return {
    text,
    links,
    formatting: Object.entries(formatting)
      .map(([tag, n]) => `${tag}:${n}`)
      .sort(),
    quotes,
  };
}

const fileKey = (file: { name: string; size: number; sha256: string }): string =>
  `${file.name}\u0000${file.size}\u0000${file.sha256}`;

/** Compares what Brief meant to save with what iCloud Mail stores. */
export function storedFidelity(intended: FidelityInput, stored: FidelityInput): FidelityResult {
  const a = htmlFeatures(intended.html);
  const b = htmlFeatures(stored.html);
  const failed: FidelityFeature[] = [];
  if (a.text !== b.text) failed.push('text');
  if (JSON.stringify(a.links) !== JSON.stringify(b.links)) failed.push('links');
  if (JSON.stringify(a.formatting) !== JSON.stringify(b.formatting)) failed.push('formatting');
  if (JSON.stringify(a.quotes) !== JSON.stringify(b.quotes)) failed.push('quotes');
  if (JSON.stringify(intended.files.map(fileKey).sort()) !== JSON.stringify(stored.files.map(fileKey).sort()))
    failed.push('files');
  return { ok: failed.length === 0, failed };
}
