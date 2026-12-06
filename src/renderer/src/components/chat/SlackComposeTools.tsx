import type { SlackComposition } from '../../../../shared/web/slackCompose';
import { slackCompositionPreview } from '../../../../shared/web/slackCompose';
import { slackEmoji } from '../../../../shared/web/sourceBody/slackEmoji';
import type { SlackEmojiListItem, SourceEmoji, SourceEmojiMap } from '../../../../shared/web/sourceEmoji';
import { MarkdownViewer } from '../markdown/MarkdownViewer';

/**
 * The custom emoji of one Slack workspace as the map the Markdown viewer reads (add-emoji-reactions-and-picker D7). A
 * saved image maps to the image and an alias to its character. A name with neither is left out, so it shows as typed.
 * A standard name is left out too: the standard emoji wins, as in message bodies.
 */
export function slackCatalogEmojiMap(catalog: readonly SlackEmojiListItem[] | undefined): SourceEmojiMap | undefined {
  if (!catalog) return undefined;
  const entries: Array<[string, SourceEmoji]> = [];
  for (const item of catalog) {
    if (slackEmoji(item.name) !== null) continue;
    if (item.image !== null) entries.push([item.name, { image: item.image, animated: item.animated }]);
    else if (item.aliasChar !== null) entries.push([item.name, { char: item.aliasChar }]);
  }
  // fromEntries makes every name an own property, `__proto__` included.
  return Object.fromEntries(entries);
}

/**
 * The local Slack-format preview of a draft (slack-text-sending). Inert: it loads nothing and sends nothing. The
 * composer's footer Preview icon toggles it; formatting lives in the shared composer controls. `emoji` holds the
 * draft workspace's custom emoji (slackCatalogEmojiMap); a `:name:` that it does not hold shows as typed.
 */
export function SlackPreview({
  body,
  composition,
  emoji,
}: {
  body: string;
  composition: SlackComposition | null;
  emoji?: SourceEmojiMap | undefined;
}): JSX.Element {
  return (
    <div className="chat-slack-preview" aria-label="Slack preview">
      <MarkdownViewer text={slackCompositionPreview(body, composition)} emoji={emoji} />
    </div>
  );
}
