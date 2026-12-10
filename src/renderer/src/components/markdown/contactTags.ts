import type { Element, Root, RootContent } from 'hast';

export interface AnswerContact {
  id: string;
  displayName: string;
}

/** Mark exact @name prose only when one turn reference identifies that Contact. */
export function tagAnswerContacts(tree: Root, contacts: readonly AnswerContact[]): void {
  const counts = new Map<string, number>();
  for (const contact of contacts) counts.set(contact.displayName, (counts.get(contact.displayName) ?? 0) + 1);
  const eligible = contacts
    .filter((contact) => contact.id && contact.displayName.trim() && counts.get(contact.displayName) === 1)
    .sort((a, b) => b.displayName.length - a.displayName.length);
  if (eligible.length === 0) return;

  function walk(parent: Root | Element, literal = false): void {
    const children: RootContent[] = [];
    for (const child of parent.children) {
      if (child.type === 'element') {
        walk(child, literal || ['a', 'code', 'pre'].includes(child.tagName));
        children.push(child);
        continue;
      }
      if (literal || child.type !== 'text') {
        children.push(child);
        continue;
      }
      const value = child.value;
      let start = 0;
      for (let at = 0; at < value.length; at++) {
        if (value[at] !== '@' || (at > 0 && /[\p{L}\p{N}_]/u.test(value[at - 1]!))) continue;
        const found = eligible.find(({ displayName }) => {
          const end = at + displayName.length + 1;
          return value.startsWith(displayName, at + 1) && (end === value.length || !/[\p{L}\p{N}_]/u.test(value[end]!));
        });
        if (!found) continue;
        if (at > start) children.push({ type: 'text', value: value.slice(start, at) });
        const end = at + found.displayName.length + 1;
        children.push({
          type: 'element',
          tagName: 'span',
          properties: { briefContact: found.id },
          children: [{ type: 'text', value: value.slice(at, end) }],
        });
        start = end;
        at = end - 1;
      }
      if (start < value.length) children.push({ type: 'text', value: value.slice(start) });
    }
    parent.children = children as Element['children'];
  }
  walk(tree);
}
