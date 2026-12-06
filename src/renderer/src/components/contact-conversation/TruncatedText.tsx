import { useLayoutEffect, useRef, useState } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { MarkdownViewer } from '../markdown/MarkdownViewer.js';
import { InlineAction } from '../ui/button.js';
import type { FullText } from '../../lib/useExpandedMessages.js';
import type { BodyDialect } from '../../../../shared/web/sourceBody/index.js';
import type { SourceEmojiMap } from '../../../../shared/web/sourceEmoji.js';

/**
 * A record's text clamped to `lines`, with "Show more" only when the clamp
 * hides something. Whether it is expanded, and its whole text past the
 * excerpt, belong to the conversation (useExpandedMessages), one entry per
 * record, so each message expands on its own and stays so while the list
 * remounts its row. Expanded, the whole text replaces the excerpt once read;
 * if it cannot be read, the record itself is offered.
 *
 * An email (native-email-rendering D11) stays clamped and offers "Show email" instead, whether or not its text is
 * clamped: it opens the email in the Contact rail's email pane, as Inbox's reader shows it.
 */
export function TruncatedText({
  text,
  dialect,
  lines,
  excerptTruncated,
  expanded,
  full,
  onToggle,
  href,
  onOpen,
  onShowEmail,
  emoji,
  fullEmoji,
}: {
  text: string;
  /** How the record's stored body is read (preserve-source-formatting D2). */
  dialect: BodyDialect;
  lines: 4 | 6;
  excerptTruncated: boolean;
  expanded: boolean;
  full: FullText | undefined;
  onToggle: () => void;
  href: string;
  onOpen: () => void;
  /** An email's "Show email", in place of "Show more" and "Show less". */
  onShowEmail?: (() => void) | undefined;
  /** A Slack row: the saved custom emoji of the excerpt, and of the whole text once it is read. */
  emoji?: SourceEmojiMap | undefined;
  fullEmoji?: SourceEmojiMap | undefined;
}): JSX.Element {
  const [clamped, setClamped] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || expanded) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);
  const more = clamped || excerptTruncated || expanded;
  const whole = expanded && full?.state === 'ready';
  const shown = whole ? full.text : text;
  return (
    <div className="contact-conversation__text">
      <div
        ref={box}
        className={
          expanded
            ? 'contact-conversation__body'
            : `contact-conversation__body contact-conversation__clamp contact-conversation__clamp--${lines}`
        }
      >
        <MarkdownViewer text={shown} dialect={dialect} emoji={whole ? (fullEmoji ?? emoji) : emoji} />
      </div>
      {expanded && excerptTruncated && full?.state === 'loading' ? (
        <p role="status" className="contact-conversation__continues">
          Loading the rest…
        </p>
      ) : null}
      {expanded && excerptTruncated && (!full || full.state === 'failed') ? (
        <p className="contact-conversation__continues">
          Could not load the rest of this message.{' '}
          <Link to={href} onClick={onOpen}>
            Open
          </Link>
        </p>
      ) : null}
      {onShowEmail ? (
        <InlineAction tone="link" strong className="contact-conversation__more" onClick={onShowEmail}>
          Show email
        </InlineAction>
      ) : more ? (
        <InlineAction
          tone="link"
          strong
          className="contact-conversation__more"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? 'Show less' : 'Show more'}
        </InlineAction>
      ) : null}
    </div>
  );
}
