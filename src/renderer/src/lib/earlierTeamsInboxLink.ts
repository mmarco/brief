/**
 * An Inbox link saved before unify-teams-shared-surfaces (navigation history, a bookmark of the address) names a Teams
 * conversation by the Microsoft account key and native ids: `teamsAccount`, `teamsChat`, `teamsMessage` and `parent`.
 * Teams rows now open in the shared Inbox reader by the `record` and `group` parameters. Main resolves the earlier link
 * once (chatTeamsLink, the one converter) and the page replaces the address with the shared form. Nothing is written
 * to Teams.
 */
import { useEffect, useState } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';
import { brief } from './brief.js';

const FIELDS = ['teamsAccount', 'teamsChat', 'teamsMessage', 'parent'] as const;
const MAX_FIELD = 2048;

/** Removes the earlier Teams parameters from `params`. */
export function clearEarlierTeamsInboxLink(params: URLSearchParams): void {
  for (const name of FIELDS) params.delete(name);
}

interface EarlierLink {
  account: string;
  conversation: string;
  message: string | null;
}
function earlierLink(params: URLSearchParams): EarlierLink | null {
  const account = params.get('teamsAccount'),
    conversation = params.get('teamsChat');
  if (
    !account ||
    !conversation ||
    FIELDS.some((name) => params.getAll(name).length > 1 || (params.get(name)?.length ?? 0) > MAX_FIELD)
  )
    return null;
  // A thread link without a message opens its root post.
  return { account, conversation, message: params.get('teamsMessage') || params.get('parent') || null };
}

/** What the page shows for an earlier Teams link while main resolves it. */
export interface EarlierTeamsInboxLink {
  /**
   * 'resolving' while main answers; 'unavailable' when the account or conversation is no longer in Brief; 'failed'
   * when a read failed, so the page offers Retry.
   */
  state: 'resolving' | 'unavailable' | 'failed';
  retry(): void;
}

/**
 * Resolves an earlier Teams link of the current address once and replaces it with the shared target. Null without an
 * earlier link. A failed read ends in 'failed' with Retry, never in an endless 'resolving'.
 */
export function useEarlierTeamsInboxLink(
  params: URLSearchParams,
  setParams: SetURLSearchParams,
  enabled: boolean,
): EarlierTeamsInboxLink | null {
  const link = enabled ? earlierLink(params) : null;
  const key = link ? JSON.stringify(link) : null;
  const [ended, setEnded] = useState<{ key: string; state: 'unavailable' | 'failed' } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!link || !key) return;
    let current = true;
    setEnded(null);
    const resolve = async (): Promise<void> => {
      const answer = await brief().chatTeamsLink({
        accountId: link.account,
        nativeConversationId: link.conversation,
        message: link.message,
      });
      if (!current) return;
      // A link without a message, or one whose message is gone, opens the conversation at its newest message.
      const recordId =
        answer?.messageId ??
        (answer
          ? (await brief().chatHistory({ conversation: answer.conversation, limit: 1 })).messages.at(-1)?.id
          : undefined);
      if (!current) return;
      if (!answer || !recordId) {
        setEnded({ key, state: 'unavailable' });
        return;
      }
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          clearEarlierTeamsInboxLink(next);
          next.set('record', recordId);
          next.set(
            'group',
            JSON.stringify({
              source: 'teams',
              accountId: answer.conversation.accountId,
              identity: { kind: 'native', id: answer.conversation.nativeConversationId },
            }),
          );
          return next;
        },
        { replace: true },
      );
    };
    // One chain: a failure of either read ends here.
    resolve().catch(() => {
      if (current) setEnded({ key, state: 'failed' });
    });
    return () => {
      current = false;
    };
  }, [key, attempt]);
  if (!key) return null;
  return {
    state: ended?.key === key ? ended.state : 'resolving',
    retry: () => setAttempt((n) => n + 1),
  };
}
