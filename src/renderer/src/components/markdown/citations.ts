import type { Element, Root, RootContent } from 'hast';
import { splitCitations } from '../../../../shared/web/citations.js';
import { contentHref } from '../../lib/openContent.js';

export interface MarkdownCitations {
  streaming: boolean;
  titleById: ReadonlyMap<string, string>;
  hrefById?: ReadonlyMap<string, string> | undefined;
}
export function citationHref(id: string, hrefById?: ReadonlyMap<string, string>): string | null {
  return hrefById?.get(id) ?? (id.startsWith('content:') ? contentHref(id.slice(8)) : null);
}

/** Protect IDs from Markdown parsing; only this private map can authorize a node. */
export function protectCitations(text: string, citations: MarkdownCitations) {
  let prefix = `BRIEFCITATION${crypto.randomUUID().replaceAll('-', '')}X`;
  // A nonce also prevents entity-decoded author text from guessing a marker.
  while (text.includes(prefix)) prefix += 'X';
  const originals = new Map<string, string>();
  const ids = new Map<string, string>();
  const markerById = new Map<string, string>();
  const order: string[] = [];
  const numbers = new Map<string, number>();
  const protectedText = splitCitations(text)
    .map((segment) => {
      if (segment.kind === 'text') return segment.text;
      if (segment.kind === 'pending') return segment.text;
      // Repeated labels and reference definitions must retain identical bytes
      // so CommonMark can resolve them before literal link restoration.
      const marker = markerById.get(segment.id) ?? `${prefix}${originals.size}END`;
      markerById.set(segment.id, marker);
      originals.set(marker, `{{cite:${segment.id}}}`);
      ids.set(marker, segment.id);
      return marker;
    })
    .join('');
  // Keep unfinished text through parsing: code/link syntax after an opening
  // placeholder must survive. Only eligible prose hides the pending tail.
  const pending = citations.streaming
    ? splitCitations(protectedText, { streaming: true }).find((segment) => segment.kind === 'pending')
    : undefined;
  const pendingAt = pending?.kind === 'pending' ? protectedText.length - pending.text.length : protectedText.length;
  const markerRx = new RegExp(`${prefix}\\d+END`, 'g');
  const restore = (value: string) => value.replace(markerRx, (marker) => originals.get(marker) ?? marker);
  const transform = (tree: Root): void => {
    function pendingInLiteral(node: Root | RootContent): boolean {
      if (
        node.type === 'element' &&
        ['a', 'code', 'pre'].includes(node.tagName) &&
        (node.position?.start.offset ?? Infinity) <= pendingAt &&
        (node.position?.end.offset ?? -1) > pendingAt
      )
        return true;
      return 'children' in node && node.children.some(pendingInLiteral);
    }
    // A literal opening brace is not a pending prose citation; later prose
    // must remain visible too, even while the answer is still streaming.
    const hiddenFrom = pending && pendingInLiteral(tree) ? protectedText.length : pendingAt;
    function walk(parent: Root | Element, literal = false): void {
      const children: RootContent[] = [];
      for (const child of parent.children) {
        if (child.type === 'element') {
          for (const [key, value] of Object.entries(child.properties)) {
            if (typeof value === 'string') child.properties[key] = restore(value);
          }
          walk(child, literal || ['a', 'code', 'pre'].includes(child.tagName));
          children.push(child);
        } else if (child.type === 'text' && !literal) {
          if ((child.position?.start.offset ?? -1) >= hiddenFrom) continue;
          if ((child.position?.end.offset ?? -1) > hiddenFrom) {
            child.value = splitCitations(child.value, { streaming: true })
              .filter((segment) => segment.kind !== 'pending')
              .map((segment) => (segment.kind === 'text' ? segment.text : `{{cite:${segment.id}}}`))
              .join('');
          }
          let start = 0;
          for (const match of child.value.matchAll(markerRx)) {
            if (match.index > start) children.push({ type: 'text', value: child.value.slice(start, match.index) });
            const id = ids.get(match[0]);
            if (id !== undefined && citations.titleById.has(id)) {
              let number = numbers.get(id);
              if (number === undefined) {
                order.push(id);
                number = order.length;
                numbers.set(id, number);
              }
              children.push({ type: 'element', tagName: 'span', properties: { briefCitation: number }, children: [] });
            } else children.push({ type: 'text', value: originals.get(match[0]) ?? match[0] });
            start = match.index + match[0].length;
          }
          children.push({ type: 'text', value: child.value.slice(start) });
        } else {
          if ('value' in child) child.value = restore(child.value);
          children.push(child);
        }
      }
      // RootContent and ElementContent differ only for doctypes, which Markdown never emits.
      parent.children = children as Element['children'];
    }
    walk(tree);
  };
  return { text: protectedText, transform, order };
}
