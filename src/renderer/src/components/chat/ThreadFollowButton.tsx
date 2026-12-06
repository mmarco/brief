import { Button, InlineAction } from '../ui/button';
import { useEffect, useRef, useState } from 'react';
import { brief } from '../../lib/brief.js';
import type { SourceDiscussionRef } from '../../../../shared/web/chat';

/**
 * Brief-local Follow or Unfollow of one discussion (complete-uat-ws03-chat-threads-stars D3), for a Threads card and
 * the discussion view's header. It writes only Brief's choice (`setChatFollow`; main announces `follow`, so the feed
 * and the Threads badge revalidate); a failure keeps the previous state and offers Retry.
 */
export function ThreadFollowButton({
  discussion,
  followed,
  onCommitted,
}: {
  discussion: SourceDiscussionRef;
  /** Whether Threads shows the discussion now: Unfollow when it does, Follow when it does not. */
  followed: boolean;
  onCommitted?: ((followed: boolean) => void) | undefined;
}): JSX.Element {
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState<boolean | null>(null),
    mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const change = (next: boolean): void => {
    setBusy(true);
    setFailed(null);
    void brief()
      .setChatFollow(discussion, next)
      .then(
        () => {
          if (mounted.current) onCommitted?.(next);
        },
        () => {
          if (mounted.current) setFailed(next);
        },
      )
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
  };
  return (
    <>
      {/* A text-weight toggle: InlineAction keeps aria-pressed; the region sets its tone. */}
      <InlineAction aria-pressed={followed} disabled={busy} onClick={() => change(!followed)}>
        {followed ? 'Unfollow' : 'Follow'}
      </InlineAction>
      {failed !== null && (
        <span role="alert">
          Could not {failed ? 'follow' : 'unfollow'} this discussion.{' '}
          <Button variant="secondary" size="compact" type="button" disabled={busy} onClick={() => change(failed)}>
            Retry
          </Button>
        </span>
      )}
    </>
  );
}
