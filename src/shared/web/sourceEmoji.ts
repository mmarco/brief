/**
 * Custom emoji of a source record (add-slack-custom-emoji-images, D4). A read that returns a full body or reactions
 * also returns this map for the record: only the names that occur in it, and only the ones that resolve. The renderer
 * gets an opaque image id, never a path, an address or the bytes.
 */

/** What one custom name shows: a saved image, or a standard emoji character (an alias of a standard name). */
export type SourceEmoji = { image: string; animated: boolean } | { char: string };
/** Custom names (without colons) of one record, to what each shows. */
export type SourceEmojiMap = Readonly<Record<string, SourceEmoji>>;

/**
 * One custom emoji of a Slack account in the emoji picker (add-emoji-reactions-and-picker D7). `image` is the image id
 * when the image is saved, else null. An alias carries what it points to: `aliasChar` or the target's `image`.
 */
export interface SlackEmojiListItem {
  name: string;
  image: string | null;
  animated: boolean;
  aliasChar: string | null;
}

/** The image-only scheme main serves saved emoji through. */
export const EMOJI_SCHEME = 'brief-emoji';
/** An image id: 32 lowercase hex characters (128 random bits). */
export const EMOJI_IMAGE_ID = /^[0-9a-f]{32}$/;

/** `brief-emoji://e/<image>`, or with `?still=1` for the first frame of an animated image. */
export function emojiImageUrl(image: string, still = false): string {
  return `${EMOJI_SCHEME}://e/${image}${still ? '?still=1' : ''}`;
}
