/** Authored Slack text only. Incoming source text keeps its existing mapper. */
export interface SlackMentionSpan {
  start: number;
  end: number;
  userId: string;
  label: string;
}
export interface SlackComposition {
  version: 1;
  mentions: SlackMentionSpan[];
}
export const SLACK_MESSAGE_CODE_POINTS = 40_000;
export const SLACK_COMPOSITION_MENTIONS = 1024;

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const boundary = (body: string, at: number): boolean =>
  !(at > 0 && at < body.length && /[\uD800-\uDBFF]/.test(body[at - 1]!) && /[\uDC00-\uDFFF]/.test(body[at]!));

export function validateSlackComposition(body: string, input: unknown): SlackComposition | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid-slack-composition');
  const value = input as Record<string, unknown>;
  if (
    value.version !== 1 ||
    !Array.isArray(value.mentions) ||
    value.mentions.length > SLACK_COMPOSITION_MENTIONS ||
    Object.keys(value).some((key) => key !== 'version' && key !== 'mentions')
  )
    throw new Error('invalid-slack-composition');
  let end = 0;
  const mentions = value.mentions.map((raw: unknown): SlackMentionSpan => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid-slack-composition');
    const span = raw as Record<string, unknown>;
    if (
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      typeof span.start !== 'number' ||
      typeof span.end !== 'number' ||
      span.start < end ||
      span.end <= span.start ||
      span.end > body.length ||
      !boundary(body, span.start) ||
      !boundary(body, span.end) ||
      typeof span.userId !== 'string' ||
      !/^[UW][A-Z0-9]{1,63}$/.test(span.userId) ||
      typeof span.label !== 'string' ||
      span.label.length < 1 ||
      span.label.length > 200 ||
      body.slice(span.start, span.end) !== `@${span.label}` ||
      Object.keys(span).some((key) => !['start', 'end', 'userId', 'label'].includes(key))
    )
      throw new Error('invalid-slack-composition');
    end = span.end;
    return { start: span.start, end: span.end, userId: span.userId, label: span.label };
  });
  return { version: 1, mentions };
}

/** Partition once so code never gains formatting/link/mention semantics. */
function codeParts(body: string): Array<{ start: number; text: string; code: boolean }> {
  const parts: Array<{ start: number; text: string; code: boolean }> = [];
  const pattern = /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)/g;
  let from = 0;
  for (const match of body.matchAll(pattern)) {
    if (match.index > from) parts.push({ start: from, text: body.slice(from, match.index), code: false });
    parts.push({ start: match.index, text: match[0], code: true });
    from = match.index + match[0].length;
  }
  if (from < body.length) parts.push({ start: from, text: body.slice(from), code: false });
  return parts;
}

function plainPayload(text: string): string {
  let result = '',
    from = 0;
  const links = /\[([^\]\n]{1,2000})\]\(((?:https?:\/\/|mailto:)[^\s<>|)]{1,2000})\)/g;
  for (const match of text.matchAll(links)) {
    result += escape(text.slice(from, match.index));
    result += `<${escape(match[2]!)}|${escape(match[1]!).replace(/\|/g, '&#124;')}>`;
    from = match.index + match[0].length;
  }
  result += escape(text.slice(from));
  // A quote prefix is authored formatting; other angle brackets stay literal.
  return result.replace(/(^|\n)&gt;(?=\s|$)/g, '$1>');
}

export function serializeSlackComposition(body: string, input: SlackComposition | null): string {
  if (!body.trim()) throw new Error('slack-message-empty');
  const composition = validateSlackComposition(body, input);
  const result = codeParts(body)
    .map((part) => {
      if (part.code) return escape(part.text);
      let out = '',
        from = 0;
      for (const mention of composition?.mentions ?? []) {
        const start = mention.start - part.start,
          end = mention.end - part.start;
        if (start < 0 || end > part.text.length) continue;
        out += plainPayload(part.text.slice(from, start)) + `<@${mention.userId}>`;
        from = end;
      }
      return out + plainPayload(part.text.slice(from));
    })
    .join('');
  if ([...result].length > SLACK_MESSAGE_CODE_POINTS) throw new Error('slack-message-too-long');
  return result;
}

export function slackCompositionPreview(body: string, input: SlackComposition | null): string {
  if (!body.trim()) return '';
  const mentions = validateSlackComposition(body, input)?.mentions ?? [];
  const markdownLiteral = (text: string): string => text.replace(/[\\`*_[\]()!#~+>\-.|]/g, '\\$&');
  const slackFormatting = (text: string): string => {
    let result = '',
      from = 0;
    const marks = /(^|[\s(])([*_~])([^*_~\n]+)\2(?=$|[\s).,!?:;])/g;
    for (const match of text.matchAll(marks)) {
      result += markdownLiteral(text.slice(from, match.index));
      const delimiter = match[2] === '*' ? '**' : match[2] === '~' ? '~~' : '_';
      result += markdownLiteral(match[1]!) + delimiter + markdownLiteral(match[3]!) + delimiter;
      from = match.index + match[0].length;
    }
    return (result + markdownLiteral(text.slice(from))).replace(/(^|\n)\\>(?=\s|$)/g, '$1>');
  };
  return codeParts(serializeSlackComposition(body, input))
    .map((part) => {
      if (part.code) return part.text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      const token = /<@([UW][A-Z0-9]+)>|<((?:https?:\/\/|mailto:)[^<>|\n]+)\|([^<>\n]+)>/g;
      let result = '',
        from = 0;
      for (const match of part.text.matchAll(token)) {
        result += slackFormatting(part.text.slice(from, match.index));
        if (match[1]) {
          result += markdownLiteral(`@${mentions.find((m) => m.userId === match[1])?.label ?? match[1]}`);
        } else {
          result += `[${markdownLiteral(match[3]!)}](${match[2]!})`;
        }
        from = match.index + match[0].length;
      }
      return result + slackFormatting(part.text.slice(from));
    })
    .join('');
}

export function editSlackComposition(
  previousBody: string,
  nextBody: string,
  input: SlackComposition | null,
): SlackComposition | null {
  const composition = validateSlackComposition(previousBody, input);
  if (!composition) return null;
  let start = 0,
    oldEnd = previousBody.length,
    nextEnd = nextBody.length;
  while (start < oldEnd && start < nextEnd && previousBody[start] === nextBody[start]) start++;
  while (oldEnd > start && nextEnd > start && previousBody[oldEnd - 1] === nextBody[nextEnd - 1]) {
    oldEnd--;
    nextEnd--;
  }
  const delta = nextEnd - oldEnd;
  return {
    version: 1,
    mentions: composition.mentions.flatMap((span) => {
      const selected = previousBody.slice(span.start, span.end);
      const ambiguous =
        previousBody.slice(start, oldEnd).includes(selected) || nextBody.slice(start, nextEnd).includes(selected);
      if (ambiguous) return [];
      if (span.end <= start) return [span];
      if (span.start >= oldEnd) return [{ ...span, start: span.start + delta, end: span.end + delta }];
      return [];
    }),
  };
}
