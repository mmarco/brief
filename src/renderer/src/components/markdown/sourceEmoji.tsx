/**
 * Custom emoji of a source body (add-slack-custom-emoji-images D6): the one inline-emoji node of the Markdown viewer,
 * its image component and the reaction chip's emoji. Only Slack passes a map today.
 *
 * The image is Brief's own element, built from a map that main resolved: an opaque id on the image-only `brief-emoji:`
 * scheme. Markdown image syntax and raw HTML still mount no image (the viewer's `disallowedElements` and `skipHtml`).
 * The alternative text is the code as typed, so a screen reader and a copy get what the person wrote. An image that
 * does not load is replaced by its code, so no broken-image mark shows.
 */
import { useEffect, useState } from 'react';
import type { Root, RootContent, Text } from 'mdast';
import type { Plugin } from 'unified';
import { emojiImageUrl, type SourceEmoji, type SourceEmojiMap } from '../../../../shared/web/sourceEmoji.js';
import { replaceSlackEmoji, slackEmoji, splitSlackCustomCodes } from '../../../../shared/web/sourceBody/slackEmoji.js';

/** Own-property lookup: a name such as `constructor` is never an emoji. */
const lookup = (emoji: SourceEmojiMap | undefined, name: string): SourceEmoji | undefined =>
  emoji && Object.hasOwn(emoji, name) ? emoji[name] : undefined;

/**
 * Splits each text node at the `:name:` codes that the map holds and puts a span in their place, with the code as
 * its text. Code and code blocks are not text nodes, and a link's address is not text, so a code in them is not read.
 */
export function remarkSourceEmoji(emoji: SourceEmojiMap): Plugin<[], Root> {
  const known = (name: string): boolean => lookup(emoji, name) !== undefined;
  const visit = (parent: Root | RootContent): void => {
    if (!('children' in parent)) return;
    const next: RootContent[] = [];
    let changed = false;
    for (const child of parent.children as RootContent[]) {
      if (child.type !== 'text') {
        visit(child);
        next.push(child);
        continue;
      }
      const parts = splitSlackCustomCodes(child.value, known);
      if (parts.length === 1 && typeof parts[0] === 'string') {
        next.push(child);
        continue;
      }
      changed = true;
      for (const part of parts) {
        if (typeof part === 'string') next.push({ type: 'text', value: part });
        else {
          const code: Text = { type: 'text', value: `:${part.name}:` };
          next.push({
            ...code,
            data: { hName: 'span', hProperties: { briefEmoji: part.name }, hChildren: [code] },
          } as RootContent);
        }
      }
    }
    if (changed) (parent as { children: RootContent[] }).children = next;
  };
  return () => (tree) => visit(tree);
}

/** Whether the system asks for reduced motion, kept current while the component is mounted. */
function useReducedMotion(): boolean {
  const query = (): MediaQueryList | undefined =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : undefined;
  const [reduced, setReduced] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const media = query();
    if (!media) return;
    const changed = (e: { matches: boolean }): void => setReduced(e.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return reduced;
}

function EmojiImage({
  name,
  image,
  animated,
  className,
  lazy = false,
}: {
  name: string;
  image: string;
  animated: boolean;
  className: string;
  lazy?: boolean | undefined;
}): JSX.Element {
  const code = `:${name}:`;
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState(false);
  // A new image (another message in a recycled row) gets its own chance to load.
  useEffect(() => setFailed(false), [image]);
  if (failed) return <>{code}</>;
  return (
    <img
      className={className}
      src={emojiImageUrl(image, animated && reduced)}
      alt={code}
      title={code}
      draggable={false}
      {...(lazy ? { loading: 'lazy' as const } : {})}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * One custom emoji in a body: the saved image, or the standard character an alias resolves to. `lazy` lets a long list
 * (the emoji picker's custom section) load an image only when it comes near the view.
 */
export function SourceEmojiImage({
  name,
  emoji,
  lazy = false,
}: {
  name: string;
  emoji: SourceEmoji;
  lazy?: boolean | undefined;
}): JSX.Element {
  if ('char' in emoji) return <>{emoji.char}</>;
  return (
    <EmojiImage name={name} image={emoji.image} animated={emoji.animated} className="markdown-emoji" lazy={lazy} />
  );
}

/**
 * A Slack reaction is an emoji name (`thumbsup`, toned `+1::skin-tone-3`) unless Slack sent the character itself. A
 * known name shows its emoji (preserve-source-formatting D7). A custom name shows as `:name:`.
 */
export const reactionLabel = (emoji: string): string =>
  /^[a-z0-9_+'-]+(?:::skin-tone-[2-6])?$/i.test(emoji) ? replaceSlackEmoji(`:${emoji}:`) : emoji;

/**
 * The emoji of a reaction chip. A standard name wins over a custom one with the same name. A custom name with a
 * saved image shows the image; an alias of a standard emoji shows the character; every other name shows as typed.
 */
export function SlackReactionEmoji({ name, emoji }: { name: string; emoji?: SourceEmojiMap | undefined }): JSX.Element {
  const cut = name.indexOf('::');
  const base = cut < 0 ? name : name.slice(0, cut);
  const custom = slackEmoji(base) === null ? lookup(emoji, base) : undefined;
  if (!custom) return <>{reactionLabel(name)}</>;
  if ('char' in custom) return <>{custom.char}</>;
  return <EmojiImage name={base} image={custom.image} animated={custom.animated} className="reaction-emoji" />;
}
