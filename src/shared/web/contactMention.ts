/** A confirmed Contact in the question text. Offsets use UTF-16, like input selection offsets. */
export interface ContactMention {
  contactId: string;
  start: number;
  end: number;
}

export function isContactMention(value: unknown, text: string): value is ContactMention {
  if (value === null || typeof value !== 'object') return false;
  const candidate = value as Partial<ContactMention>;
  const { contactId, start, end } = candidate;
  return (
    typeof contactId === 'string' &&
    contactId.length > 0 &&
    typeof start === 'number' &&
    Number.isInteger(start) &&
    start >= 0 &&
    typeof end === 'number' &&
    Number.isInteger(end) &&
    end > start + 1 &&
    end <= text.length &&
    text[start] === '@' &&
    text.slice(start + 1, end).trim().length > 0
  );
}

export function mentionQuery(text: string, mention?: ContactMention): string {
  return mention ? `${text.slice(0, mention.start)} ${text.slice(mention.end)}`.trim() : text;
}
