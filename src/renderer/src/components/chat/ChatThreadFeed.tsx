import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatScope, ChatThread, ChatThreadExcerpt } from '../../../../shared/web/chat';
import { ChatThreadCard, threadCardKey } from './ChatThreadCard';
/** Page-local, visible-only excerpts. A single active flight bounds initial work. */
export function ChatThreadFeed({
  threads,
  scope,
  revision = 0,
  onOpen,
}: {
  threads: ChatThread[];
  scope: ChatScope;
  revision?: number;
  /** Opens a thread's root record where the feed is shown (Inbox Threads); without it a card links to Chat. */
  onOpen?: ((thread: ChatThread, recordId: string) => void) | undefined;
}): JSX.Element {
  const [visible, setVisible] = useState(new Set<string>()),
    [excerpts, setExcerpts] = useState<Record<string, ChatThreadExcerpt>>({}),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [wake, setWake] = useState(0),
    flight = useRef(false),
    generation = useRef(0),
    loaded = useRef(new Set<string>()),
    foregroundRetry = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++generation.current;
    };
  }, []);
  useEffect(() => {
    ++generation.current;
    setExcerpts({});
    setErrors({});
    setWake((w) => w + 1);
  }, [revision]);
  const visibility = useCallback(
    (key: string, shown: boolean) =>
      setVisible((prior) => {
        if (prior.has(key) === shown) return prior;
        const next = new Set(prior);
        if (shown) next.add(key);
        else next.delete(key);
        return next;
      }),
    [],
  );
  useEffect(() => {
    if (flight.current) return;
    const batch = threads
      .filter((t) => visible.has(threadCardKey(t)) && !excerpts[threadCardKey(t)] && !errors[threadCardKey(t)])
      .slice(0, 16);
    if (!batch.length) return;
    flight.current = true;
    const ticket = generation.current;
    const discussions = batch.map(({ source, accountId, nativeConversationId, parentId, followTargetId }) => ({
      source,
      accountId,
      nativeConversationId,
      parentId: followTargetId ?? parentId,
    }));
    const lane =
      foregroundRetry.current || batch.some((thread) => !loaded.current.has(threadCardKey(thread)))
        ? 'foreground'
        : 'background';
    foregroundRetry.current = false;
    void brief(lane)
      .chatThreadExcerpts({ scope, discussions })
      .then((result) => {
        if (ticket !== generation.current) return;
        for (const thread of batch) loaded.current.add(threadCardKey(thread));
        setExcerpts((prior) => ({
          ...prior,
          ...Object.fromEntries(result.map((e) => [threadCardKey(e.discussion), e])),
        }));
      })
      .catch(() => {
        if (ticket !== generation.current) return;
        setErrors((prior) => ({
          ...prior,
          ...Object.fromEntries(batch.map((t) => [threadCardKey(t), 'Thread messages are unavailable.'])),
        }));
      })
      .finally(() => {
        if (!mounted.current) return;
        flight.current = false;
        setWake((w) => w + 1);
      });
  }, [visible, excerpts, errors, wake, threads]);
  const retry = (key: string): void => {
    foregroundRetry.current = true;
    setErrors((prior) => {
      const next = { ...prior };
      delete next[key];
      return next;
    });
    setExcerpts((prior) => {
      const next = { ...prior };
      delete next[key];
      return next;
    });
  };
  return (
    <>
      {threads.map((thread) => (
        <ChatThreadCard
          key={threadCardKey(thread)}
          thread={thread}
          scope={scope}
          excerpt={excerpts[threadCardKey(thread)]}
          error={errors[threadCardKey(thread)]}
          onVisible={visibility}
          onRetry={() => retry(threadCardKey(thread))}
          onOpen={onOpen}
        />
      ))}
    </>
  );
}
