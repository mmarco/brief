import { IconButton } from '../ui/button';
/**
 * One exact message's Star (message-stars; complete-uat-ws03-chat-threads-stars D8), the first control of the shared
 * mail and chat message toolbars. It draws the message's effective star (filled or outline, `aria-pressed`) and names
 * its sync status in its tooltip and a visually hidden status: Only in Brief, Saving…, Synced or a Not synced reason.
 * A Not synced star adds one icon button naming its reason, which retries (or, for a missing grant, asks the host's
 * consent seam). A provider's own message star on a source Brief does not write to (Apple Mail's flag, a WhatsApp
 * starred message) is drawn as the Star itself, with the provider named in the status; an unstar in Brief says the
 * provider still has it (unify-inbox-stars D6). Screen-reader status stays outside the message layout.
 */
import { useId } from 'react';
import { STAR_CAPABILITY } from '../../../../shared/web/messageStarCapability';
import type { MessageStarState, StarSource } from '../../../../shared/web/messageStars';
import { useMessageStar } from '../../lib/useMessageStars';
import { Icon } from '../ui/Icon';
import type { StarOrigin } from '../../../../shared/web/inboxConversations';
import {
  LASTING_STAR_OPT_OUT,
  STAR_ORIGIN_LABEL,
  STILL_STARRED_LABEL,
  StarGlyph,
  useStarShortcut,
} from '../inbox/InboxStar';

const PROVIDER_NAME: Partial<Record<StarSource, string>> = { gmail: 'Gmail', 'outlook-mail': 'Outlook' };

/** Whether a star on this message stays in Brief: a local source, an unknown one, or a record retained Deleted at source. */
export function starIsLocal(source: StarSource | undefined, retained = false): boolean {
  return retained || !source || STAR_CAPABILITY[source] === 'local';
}

/**
 * The status the Star names (exact copy, message-stars): `Only in Brief` for a local star, `Saving…`, `Synced`, or
 * a Not synced reason; null while no status applies (a supported message Brief holds no choice for, unstarred). On a
 * local source with a provider star (Apple Mail, WhatsApp), the provider's own star names the provider ("Flagged in
 * Apple Mail") and a Brief-local unstar names what the provider still has ("Still flagged in Apple Mail").
 */
export function starStatus(
  state: MessageStarState | null,
  source: StarSource | undefined,
  retained = false,
): string | null {
  if (!state) return null;
  const provider = source ? PROVIDER_NAME[source] : undefined;
  switch (state.sync) {
    case 'local':
      // Only a source Brief never writes to keeps its star after an unstar in Brief. A Gmail or Outlook `local` row
      // is a record retained Deleted at source: its unstar is Only in Brief, never "Still starred in Gmail".
      if (!state.starred && state.providerOrigin && LASTING_STAR_OPT_OUT.has(state.providerOrigin))
        return STILL_STARRED_LABEL[state.providerOrigin as Exclude<StarOrigin, 'brief'>];
      return 'Only in Brief';
    case 'saving':
      return 'Saving…';
    case 'synced':
      return 'Synced';
    case 'not-synced':
      if (source === 'gmail' && state.failure === 'consent') return 'Review Google permissions';
      if (provider && state.failure === 'consent') return `Allow star sync in ${provider}`;
      if (provider && state.failure === 'gone') return `Message no longer in ${provider}`;
      if (provider && state.failure === 'network') return `Couldn't reach ${provider}`;
      // The account is being removed: nothing can be retried.
      if (state.failure === 'removing') return 'Not synced';
      return 'Not synced · Retry';
    case 'provider':
      // A star the provider drew (Gmail, Outlook) on a record retained Deleted at source is the provider's, not Brief's.
      if (providerDrew(state, source)) return retained ? STAR_ORIGIN_LABEL[state.providerOrigin!] : 'Synced';
      // Apple Mail's flag or a WhatsApp starred message that Brief holds no choice for: the provider's own star.
      if (state.starred && state.providerOrigin) return STAR_ORIGIN_LABEL[state.providerOrigin];
      if (starIsLocal(source, retained)) return 'Only in Brief';
      return state.starred ? 'Synced' : null;
  }
}

/** Brief holds no choice and the star drawn is the provider's own (Gmail's STARRED label, Outlook's flag). */
function providerDrew(state: MessageStarState, source: StarSource | undefined): boolean {
  return state.sync === 'provider' && state.starred && !!state.providerOrigin && !!source && !!PROVIDER_NAME[source];
}

interface Props {
  recordId: string;
  /** The message's source: decides whether the star syncs; unknown means Only in Brief. */
  source?: StarSource | undefined;
  /** The record is retained Deleted at source: its star is Only in Brief, whatever its source. */
  retained?: boolean | undefined;
  /** The message cannot be acted on (removed, or its account is going). */
  unavailable?: boolean | undefined;
  compact?: boolean;
  iconSize?: number | undefined;
  /**
   * Outlook's star-sync consent: the host asks the provider and calls `retry` after a grant.
   * Gmail uses shared Google account permissions and an explicit Retry instead.
   */
  onAllow?: ((recordId: string, source: StarSource, retry: () => void) => void) | undefined;
  /** The mail reader header's star: S toggles it (inbox-filters "A conversation star is one Brief choice"). */
  shortcut?: boolean | undefined;
}

export function MessageStar({
  recordId,
  source,
  retained = false,
  unavailable = false,
  compact = false,
  iconSize,
  onAllow,
  shortcut = false,
}: Props): JSX.Element {
  const star = useMessageStar(recordId);
  useStarShortcut(shortcut && !unavailable ? star.toggle : null);
  const status = star.committing && !star.state ? 'Saving…' : starStatus(star.state, source, retained);
  const failure = star.failed
    ? "Couldn't save this star · Retry"
    : star.state?.sync === 'not-synced' && star.state.failure !== 'removing' && !star.committing
      ? status
      : null;
  const consent = !star.failed && star.state?.sync === 'not-synced' && star.state.failure === 'consent';
  const statusId = useId();
  const buttonSize = compact ? 'small' : 'compact';
  const starSize = iconSize ?? (compact ? 16 : 18);
  const retryIconSize = iconSize ?? (compact ? 16 : 20);
  return (
    <>
      <IconButton
        variant="ghost"
        size={buttonSize}
        className={`message-star brief-star-button${star.starred ? ' message-star--set brief-star-button--set' : ''}`}
        label="Star"
        aria-pressed={star.starred}
        aria-describedby={status ? statusId : undefined}
        aria-busy={star.committing || star.state?.sync === 'saving' || undefined}
        aria-keyshortcuts={shortcut ? 'S' : undefined}
        title={
          unavailable
            ? 'This message is unavailable'
            : status
              ? `${star.starred ? 'Starred' : 'Star'}${shortcut ? ' (S)' : ''} · ${status}`
              : `Star${shortcut ? ' (S)' : ''}`
        }
        // Only an unavailable message disables the Star (the Input color). Before its state loads it keeps its state
        // color, and `toggle` ignores a click.
        disabled={unavailable}
        onClick={(event) => {
          event.stopPropagation();
          star.toggle();
        }}
      >
        <StarGlyph filled={star.starred} size={starSize} />
      </IconButton>
      {failure && consent && source === 'gmail' ? (
        <IconButton
          variant="ghost"
          size={buttonSize}
          type="button"
          className="message-star__retry"
          label="Retry star sync"
          title="Retry star sync"
          data-extra
          onClick={(event) => {
            event.stopPropagation();
            star.retry();
          }}
        >
          <Icon name="refresh" size={retryIconSize} />
        </IconButton>
      ) : null}
      {failure && consent && source === 'gmail' ? (
        <a
          className="message-star__retry"
          aria-label={failure}
          title={failure}
          data-extra
          href={`#/settings/google${star.state?.accountKey ? `?account=${encodeURIComponent(star.state.accountKey)}` : ''}`}
          onClick={(event) => event.stopPropagation()}
        >
          <Icon name="sync_problem" size={retryIconSize} />
        </a>
      ) : failure ? (
        <IconButton
          variant="ghost"
          size={buttonSize}
          type="button"
          className="message-star__retry"
          label={failure}
          title={failure}
          data-extra
          onClick={(event) => {
            event.stopPropagation();
            if (consent && onAllow && source) onAllow(recordId, source, () => star.retry());
            else star.retry();
          }}
        >
          <Icon name="sync_problem" size={retryIconSize} />
        </IconButton>
      ) : null}
      {/* The status describes the Star; it is not a live region, so a history of starred messages announces nothing. */}
      {status ? (
        <span id={statusId} className="brief-visually-hidden">
          {status}
        </span>
      ) : null}
      {star.failed ? (
        <span className="brief-visually-hidden" role="alert">
          Couldn't save this star.
        </span>
      ) : null}
    </>
  );
}
