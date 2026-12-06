import { readableMarkdown, remarkPluginsFor } from '../../../../shared/web/obsidianMarkdown.js';
import type { SourceEntry } from '../../../../shared/web/types.js';

/**
 * Both the React viewer and compact previews use this local grammar: GFM plus
 * Obsidian wikilinks and embeds, from the one grammar owner (D94, D98). A
 * source body also gets its line breaks and, for Obsidian, callouts and
 * highlights (preserve-source-formatting D4). No dialect is an Ask answer.
 */
export const markdownPlugins = remarkPluginsFor;
export { readableMarkdown };

function previewFromReadable(readable: string, limit: number): string {
  return readable.length > limit ? `${readable.slice(0, limit).trimEnd()}…` : readable;
}

export function markdownPreview(text: string, limit = 110): string {
  return previewFromReadable(readableMarkdown(text), limit);
}

// Saved copies can appear in both the rail and a citation card. Keep only the
// derived readable text while the frozen entry is reachable, so each surface
// can apply its own excerpt length without parsing the body again.
const savedCopyReadable = new WeakMap<SourceEntry, { bodyMd: string; readable: string }>();

export function savedCopyMarkdownPreview(entry: SourceEntry, limit = 110): string {
  const bodyMd = entry.bodyMd ?? '';
  let cached = savedCopyReadable.get(entry);
  if (!cached || cached.bodyMd !== bodyMd) {
    // Only an Obsidian copy reads callouts and highlights; other sources keep those signs as typed.
    cached = { bodyMd, readable: readableMarkdown(bodyMd, { obsidian: entry.source === 'obsidian' }) };
    savedCopyReadable.set(entry, cached);
  }
  return previewFromReadable(cached.readable, limit);
}
