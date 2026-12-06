import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import type { ChatFavoriteTarget } from '../../../../shared/web/chat';
import { useOptionalChatState } from '../../lib/chatState';
import { StarGlyph } from '../inbox/InboxStar';
import { IconButton } from '../ui/button';
/** A Brief-local favorite. `compact`: a star icon button, as beside the Search page's field (polish-manuscript-red-screens). */
export function ChatFavoriteButton({
  target,
  compact = false,
}: {
  target: ChatFavoriteTarget;
  compact?: boolean | undefined;
}): JSX.Element {
  const revision = useOptionalChatState()?.revision ?? 0;
  return <FavoriteControl key={JSON.stringify(target)} target={target} revision={revision} compact={compact} />;
}
function FavoriteControl({
  target,
  revision,
  compact,
}: {
  target: ChatFavoriteTarget;
  revision: number;
  compact: boolean;
}): JSX.Element {
  const heldTarget = useRef(target).current;
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (busy) return;
    let current = true;
    const read = async (): Promise<boolean> =>
      brief(favorite === null ? 'foreground' : 'background').chatFavoriteState(heldTarget);
    void read()
      .then((result) => {
        if (current) setFavorite(result);
      })
      .catch(() => {
        if (current) setError('Favorites unavailable.');
      });
    return () => {
      current = false;
    };
  }, [heldTarget, revision, busy]);
  const change = (): void => {
    // A background re-read does not block a known state: Chat revisions can restart it faster than it finishes.
    // Setting `busy` re-runs the read effect, whose cleanup drops any reply started before this write.
    if (favorite === null || busy) return;
    const next = !favorite;
    setBusy(true);
    setError('');
    void brief()
      .setChatFavorite(heldTarget, next)
      .then(() => {
        if (mounted.current) setFavorite(next);
      })
      .catch(() => {
        if (mounted.current) setError('Could not update favorite.');
      })
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
  };
  const name = favorite ? 'Remove favorite' : 'Add favorite';
  const disabled = busy || favorite === null;
  if (compact)
    return (
      <>
        <IconButton
          variant="ghost"
          className={`chat-favorite-button chat-favorite-button--compact brief-star-button${favorite ? ' brief-star-button--set' : ''}`}
          data-testid="favorite-toggle"
          label={name}
          title={name}
          aria-pressed={favorite === true}
          // Loading or saving is busy, not unavailable: the star keeps its state color (the shared star states paint
          // only a disabled star in Input), and `change` ignores a click.
          aria-busy={disabled || undefined}
          onClick={change}
        >
          <StarGlyph filled={favorite === true} size={20} />
        </IconButton>
        {error && (
          <span role="status" className="chat-favorite-button__error">
            {error}
          </span>
        )}
      </>
    );
  return (
    <>
      <button
        className="chat-favorite-button"
        aria-label={name}
        aria-pressed={favorite === true}
        disabled={disabled}
        onClick={change}
      >
        <StarGlyph size={18} filled={favorite === true} />
        <span>{favorite ? 'Favorited' : 'Favorite'}</span>
      </button>
      {error && <span role="status">{error}</span>}
    </>
  );
}
