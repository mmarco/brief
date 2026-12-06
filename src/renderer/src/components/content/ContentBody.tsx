/**
 * The body panel of every Content detail view. `bodyStatus` exists so an
 * unmaterialized body is distinguishable from a genuinely empty one: every
 * value gets its own visible, honest state (BODY_NOTICE).
 *
 * Rendering safety: `bodyMd` is sanitized Markdown rendered through
 * react-markdown with raw HTML and images disabled. Links are buttons routed
 * through main's allowlisted `openExternal`; nothing here uses
 * dangerouslySetInnerHTML or loads a remote resource.
 */
import { MarkdownViewer, type WikilinkTargets } from '../markdown/MarkdownViewer.js';
import type { ContentBodyStatus } from '../../../../shared/web/types.js';
import type { BodyDialect } from '../../../../shared/web/sourceBody/index.js';
import type { SourceEmojiMap } from '../../../../shared/web/sourceEmoji.js';

/**
 * What the user is told when a body is not simply present. `null` for 'ok'
 * and there is body text — nothing to explain in that case.
 */
const BODY_NOTICE: Record<ContentBodyStatus, string | null> = {
  ok: null,
  'source-empty': 'This item has no body. The message really is empty.',
  'not-downloaded': 'The body has not been downloaded to this Mac yet. iCloud or your mail server still has it.',
  partial: 'Only part of this body could be read, so what follows is incomplete.',
  encrypted: 'This item is password-protected. Brief cannot read it without the password.',
  failed: 'Brief could not decode this body. The imported message and its attachments remain available for inspection.',
};

/** Statuses where whatever text we do have is still worth showing. */
const SHOWS_TEXT: ReadonlySet<ContentBodyStatus> = new Set<ContentBodyStatus>(['ok', 'partial']);

/** 'warn' gets the amber treatment; 'info' is muted. */
const BODY_TONE: Record<ContentBodyStatus, 'info' | 'warn'> = {
  ok: 'info',
  'source-empty': 'info',
  'not-downloaded': 'info',
  partial: 'warn',
  encrypted: 'warn',
  failed: 'warn',
};

/**
 * The body panel. Never `dangerouslySetInnerHTML`; `bodyMd` goes in as a
 * Markdown with raw HTML and images disabled.
 */
export function ContentBody({
  status,
  bodyMd,
  wikilinks,
  dialect,
  emoji,
}: {
  status: ContentBodyStatus;
  bodyMd: string | null;
  /** A live Obsidian note's resolved wikilinks; every other body leaves them labels. */
  wikilinks?: WikilinkTargets | undefined;
  /** How the stored body is read (preserve-source-formatting D2). */
  dialect?: BodyDialect | undefined;
  /** The record's saved custom emoji (Slack); every other body passes none. */
  emoji?: SourceEmojiMap | undefined;
}): JSX.Element {
  const text = bodyMd ?? '';
  const hasText = text.trim().length > 0;
  const notice = BODY_NOTICE[status];
  const showText = SHOWS_TEXT.has(status) && hasText;

  return (
    <section className="content-detail__body" data-testid="content-body" data-body-status={status}>
      {notice !== null ? (
        <p
          className={`content-detail__notice content-detail__notice--${BODY_TONE[status]}`}
          data-testid={`content-body-notice-${status}`}
        >
          {notice}
        </p>
      ) : null}

      {showText ? (
        <div className="content-markdown" data-testid="content-body-md">
          <MarkdownViewer text={text} wikilinks={wikilinks} dialect={dialect} emoji={emoji} />
        </div>
      ) : null}

      {/*
        'ok' with nothing in it is a status/content mismatch — the ingestion
        pipeline said the body materialized fine and then stored nothing.
        Say so rather than rendering an empty panel, which is the very
        ambiguity body_status was introduced to kill.
      */}
      {status === 'ok' && !hasText ? (
        <p className="muted" data-testid="content-body-empty-ok">
          No body text was stored for this item.
        </p>
      ) : null}
    </section>
  );
}
