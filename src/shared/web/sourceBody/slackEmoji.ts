import { SLACK_EMOJI, SLACK_EMOJI_SKIN_TONES } from './slackEmojiData';

/** The emoji for a Slack name without colons (`+1`, `tada`), or null for an unknown or custom name. */
export function slackEmoji(name: string): string | null {
  return Object.hasOwn(SLACK_EMOJI, name) ? (SLACK_EMOJI[name] ?? null) : null;
}

/** Emoji → its first Slack name in name order (`👍` → `+1`, not `thumbsup`). Built on the first call. */
let namesByChar: Map<string, string> | null = null;

/** The Slack name of a standard emoji character, or null when Slack has none. */
export function slackNameOf(char: string): string | null {
  if (namesByChar === null) {
    namesByChar = new Map();
    for (const [name, emoji] of Object.entries(SLACK_EMOJI)) {
      if (!namesByChar.has(emoji)) namesByChar.set(emoji, name);
    }
  }
  return namesByChar.get(char) ?? null;
}

/**
 * One scan finds either a link token or an emoji code. A link token is kept whole, so a code
 * inside it never changes. A code needs a non-word character or a line edge on both sides. The
 * name class is bounded, so the scan stays linear in the input length.
 */
const LINK_OR_CODE =
  /(https?:\/\/\S+)|(?<![\p{L}\p{N}_]):([a-z0-9_+-]{1,100}):(?::skin-tone-([2-6]):)?(?![\p{L}\p{N}_])/gu;

/** Replaces every known `:name:` (and a following `:skin-tone-2:` … `:skin-tone-6:`) in text. */
export function replaceSlackEmoji(text: string): string {
  return text.replace(
    LINK_OR_CODE,
    (match: string, link: string | undefined, name: string | undefined, tone: string | undefined) => {
      if (link !== undefined || name === undefined) return match;
      const emoji = slackEmoji(name);
      if (emoji === null) return match;
      if (tone === undefined) return emoji;
      const toneIndex = Number(tone) - 2;
      const toned = Object.hasOwn(SLACK_EMOJI_SKIN_TONES, name) ? SLACK_EMOJI_SKIN_TONES[name]?.[toneIndex] : undefined;
      return toned ?? emoji + (slackEmoji(`skin-tone-${tone}`) ?? '');
    },
  );
}

/**
 * Name characters of a custom code: lowercase letters, letters without case, modifier letters and combining marks in
 * any script, digits, `_`, `+`, `'` and `-`. Slack allows names such as `ありがとう` and `サンキュー` (its long-vowel
 * mark is a modifier letter; Thai and Devanagari vowel signs are marks). The standard table above keeps its ASCII
 * pattern.
 */
export const SLACK_CUSTOM_NAME = /^[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}_+'-]{1,100}$/u;

/** A link token (kept whole) or one `:name:` of a custom name, with the same edges as LINK_OR_CODE. */
const LINK_OR_CUSTOM =
  /(https?:\/\/\S+)|(?<![\p{L}\p{N}_]):([\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}_+'-]{1,100}):(?![\p{L}\p{N}_])/gu;

/** The distinct names of `:name:` codes in `text` that are not standard emoji. Link tokens are skipped. */
export function slackCustomCodes(text: string): string[] {
  if (!text.includes(':')) return [];
  const names = new Set<string>();
  for (const m of text.matchAll(LINK_OR_CUSTOM)) {
    const name = m[2];
    if (name !== undefined && slackEmoji(name) === null) names.add(name);
  }
  return [...names];
}

/**
 * `text` split at each custom code that `known` accepts: the text between codes as strings, each code as `{ name }`.
 * Every character of `text` is in the result exactly one time. The reader's scan (slackCustomCodes) and the viewer's
 * split use the one pattern, so they cannot drift.
 */
export function splitSlackCustomCodes(
  text: string,
  known: (name: string) => boolean,
): Array<string | { name: string }> {
  if (!text.includes(':')) return [text];
  const parts: Array<string | { name: string }> = [];
  let from = 0;
  for (const m of text.matchAll(LINK_OR_CUSTOM)) {
    const name = m[2];
    if (name === undefined || !known(name)) continue;
    if (m.index > from) parts.push(text.slice(from, m.index));
    parts.push({ name });
    from = m.index + m[0].length;
  }
  if (from < text.length || parts.length === 0) parts.push(text.slice(from));
  return parts;
}
