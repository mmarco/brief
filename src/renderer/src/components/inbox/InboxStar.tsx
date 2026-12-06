/** The conversation star control on Inbox rows and in the reader (inbox-filters "A conversation star is one Brief choice"). */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { InboxConversationRef, StarOrigin } from '../../../../shared/web/inboxConversations';
import { brief } from '../../lib/brief.js';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';

/** Where a star came from, as the Starred origins say it. */
export const STAR_ORIGIN_LABEL: Record<StarOrigin, string> = {
  gmail: 'Starred in Gmail',
  'apple-mail': 'Flagged in Apple Mail',
  'outlook-mail': 'Flagged in Outlook',
  slack: 'Starred channel in Slack',
  whatsapp: 'Starred in WhatsApp',
  brief: 'Starred in Brief',
};
type SourceStar = Exclude<StarOrigin, 'brief'>;
/** A source star that a Brief-local "not starred" choice hides: the source still has it (unify-inbox-stars D6). */
export const STILL_STARRED_LABEL: Record<SourceStar, string> = {
  gmail: 'Still starred in Gmail',
  'apple-mail': 'Still flagged in Apple Mail',
  'outlook-mail': 'Still flagged in Outlook',
  slack: 'Still starred in Slack',
  whatsapp: 'Still starred in WhatsApp',
};
/**
 * The sources whose hidden star is a lasting Brief-local choice: Brief never writes to them, so the source keeps its
 * star. A hidden Gmail or Outlook star is a write that is still saving or not synced (the message's own status says
 * that), or a record retained Deleted at source; neither may say "Still".
 */
export const LASTING_STAR_OPT_OUT: ReadonlySet<StarOrigin> = new Set<StarOrigin>(['apple-mail', 'slack', 'whatsapp']);

/**
 * The "Still …" text of a conversation control, or null when no source still holds a star the user removed in Brief.
 * `hidden` describes the stored state (`stored`); while the control shows another state (a save not yet re-read), the
 * text would be stale, so there is none.
 */
function stillStarred(hidden: readonly StarOrigin[] | undefined, shown: boolean, stored: boolean): string | null {
  if (shown !== stored) return null;
  const still = (hidden ?? [])
    .filter((origin): origin is SourceStar => LASTING_STAR_OPT_OUT.has(origin))
    .map((origin) => STILL_STARRED_LABEL[origin]);
  return still.length ? still.join(' · ') : null;
}

/**
 * The star glyph. The local Material Symbols font is static (no FILL axis), so `Icon`'s `filled` draws an
 * outline; a filled star is this inline path (Material Symbols' own filled star) in the current color.
 */
export function StarGlyph({ filled, size = 18 }: { filled: boolean; size?: number }): JSX.Element {
  if (!filled) return <Icon name="star" size={size} />;
  return (
    <svg
      className="inbox-star__glyph"
      width={size}
      height={size}
      viewBox="0 -960 960 960"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="m233-80 65-281L80-550l288-25 112-265 112 265 288 25-218 189 65 281-247-149L233-80Z"
      />
    </svg>
  );
}

/**
 * A conversation's star: optimistic, with the last stored state restored and Retry offered on a failed save.
 * Saves may overlap (a double click, S twice); only the latest one may revert, so an earlier failure never undoes
 * a later choice.
 */
export function useBriefStar(
  conversation: InboxConversationRef,
  initial: boolean,
): { starred: boolean; failed: boolean; toggle(): void; retry(): void } {
  const [starred, setStarred] = useState(initial),
    // The value a failed save wanted; Retry saves it again.
    [pending, setPending] = useState<boolean | null>(null);
  const latest = useRef(0),
    // The state last known to be stored: a re-read's, or the latest save's once it succeeded.
    stored = useRef(initial);
  // A re-read list or target carries the stored state.
  useEffect(() => {
    stored.current = initial;
    setStarred(initial);
  }, [initial]);
  const save = async (next: boolean): Promise<void> => {
    const mine = ++latest.current;
    setStarred(next);
    setPending(null);
    try {
      await brief().setInboxStar({ conversation, starred: next });
      if (mine === latest.current) stored.current = next;
    } catch {
      if (mine !== latest.current) return;
      setStarred(stored.current);
      setPending(next);
    }
  };
  return {
    starred,
    failed: pending !== null,
    toggle: () => void save(!starred),
    retry: () => {
      if (pending !== null) void save(pending);
    },
  };
}

/**
 * S toggles the reader's star, unless a field, menu or dialog has the key or a modifier is held. One reader mounts
 * one owner: the conversation star, or in a mail reader the selected message's star (unify-inbox-reader-headers D3).
 */
export function useStarShortcut(toggle: (() => void) | null): void {
  useEffect(() => {
    if (!toggle) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 's' && event.key !== 'S') return;
      // A held key toggles once.
      if (event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // A key aimed at the window or document has no element to check.
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], [role="listbox"]',
        )
      )
        return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
}

export interface InboxStarProps {
  conversation: InboxConversationRef;
  /**
   * The visible star origins. The control does not read them: its state is `starred` and its "Still" text comes from
   * `hiddenOrigins`. The prop stays because the change's Interfaces list fixes this shape, and callers pass the same
   * origins that line 3 and the sender card name.
   */
  origins: readonly StarOrigin[] | undefined;
  /** The conversation star control's state: a star of any origin (unify-inbox-stars D1). */
  starred: boolean | undefined;
  /** Source origins that a Brief-local "not starred" choice hides (unify-inbox-stars D6). */
  hiddenOrigins?: readonly StarOrigin[] | undefined;
}

function StarError({ retry }: { retry(): void }): JSX.Element {
  return (
    <span role="alert" className="inbox-star__error">
      Could not save the star.{' '}
      <button type="button" onClick={retry}>
        Retry
      </button>
    </span>
  );
}

export function InboxRowStar({
  conversation,
  starred,
  hiddenOrigins,
  children,
}: InboxStarProps & {
  children(control: ReactNode): ReactNode;
}): JSX.Element {
  const star = useBriefStar(conversation, starred ?? false);
  const still = stillStarred(hiddenOrigins, star.starred, starred ?? false);
  const button = useRef<HTMLButtonElement>(null);
  const ownsFocus = useRef(false);
  useEffect(() => {
    const control = button.current;
    const list = control?.closest('ol');
    return () => {
      if (!control || !ownsFocus.current) return;
      window.setTimeout(() => {
        if (!control.isConnected && document.activeElement === document.body && list?.isConnected) list.focus();
      }, 0);
    };
  }, []);
  const name = star.starred ? 'Remove star' : 'Star';
  return (
    <>
      {children(
        <IconButton
          ref={button}
          variant="ghost"
          size="small"
          className={`inbox-star brief-star-button${star.starred ? ' brief-star-button--set' : ''}`}
          data-testid="inbox-row-star"
          label={name}
          title={still ? `${name} · ${still}` : name}
          aria-description={still ?? undefined}
          aria-pressed={star.starred}
          onClick={star.toggle}
          onFocus={() => {
            ownsFocus.current = true;
          }}
          onBlur={() => {
            ownsFocus.current = false;
          }}
        >
          <StarGlyph filled={star.starred} size={16} />
        </IconButton>,
      )}
      {star.failed ? <StarError retry={star.retry} /> : null}
    </>
  );
}

export function InboxStar({ conversation, starred, hiddenOrigins }: InboxStarProps): JSX.Element {
  const star = useBriefStar(conversation, starred ?? false);
  useStarShortcut(star.toggle);
  const still = stillStarred(hiddenOrigins, star.starred, starred ?? false);
  const name = star.starred ? 'Remove star' : 'Star';
  return (
    <span className="inbox-star-wrap inbox-star-wrap--reader">
      <IconButton
        variant="ghost"
        size="compact"
        className={`inbox-star brief-star-button${star.starred ? ' brief-star-button--set' : ''}`}
        data-testid="inbox-reader-star"
        aria-pressed={star.starred}
        label={name}
        aria-keyshortcuts="S"
        title={still ? `${name} (S) · ${still}` : `${name} (S)`}
        aria-description={still ?? undefined}
        onClick={star.toggle}
      >
        <StarGlyph filled={star.starred} />
      </IconButton>
      {star.failed ? <StarError retry={star.retry} /> : null}
    </span>
  );
}
