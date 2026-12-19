import { useState } from 'react';
import type { TeamsConversation } from '../../../../shared/web/teamsView';
import { Button } from '../ui/button';
import { brief } from '../../lib/brief';

/**
 * One explicit Teams message action through main's Teams action owner (teamsAction, teams_attempts). The shared message
 * toolbar uses it. A reaction passes `emoji` (null removes it).
 */
export async function submitTeamsMessageAction(
  account: string,
  conversation: Pick<TeamsConversation, 'id' | 'kind' | 'teamId'>,
  message: { id: string; revision: number },
  root: string | null,
  action: { kind: 'edit'; body: string } | { kind: 'delete' } | { kind: 'reaction'; emoji: string | null },
): Promise<'confirmed' | 'refused' | 'uncertain'> {
  const target = {
    conversation: conversation.id,
    message: message.id,
    revision: message.revision,
    ...(conversation.kind === 'channel' && conversation.teamId ? { teamId: conversation.teamId, root } : {}),
  };
  const result = await brief().teamsAction({
    accountKey: account,
    attempt: crypto.randomUUID(),
    action:
      action.kind === 'reaction'
        ? {
            conversation: conversation.id,
            message: message.id,
            revision: message.revision,
            kind: 'reaction',
            emoji: action.emoji,
          }
        : action.kind === 'edit'
          ? { ...target, kind: 'edit', body: action.body }
          : { ...target, kind: 'delete', confirmed: true },
  });
  // Only a new chat answers with provider evidence. Any other object result is not a known outcome.
  return typeof result === 'string' ? result : 'uncertain';
}

export function TeamsReadAction({
  account,
  conversation,
  read,
  refresh,
}: {
  account: string;
  conversation: string;
  read: boolean;
  refresh: () => void;
}) {
  const [state, setState] = useState<'ready' | 'busy' | 'refused' | 'uncertain'>('ready');
  if (state === 'uncertain') return <span role="alert">Couldn’t confirm read status.</span>;
  const label = read ? 'Mark as unread in Teams' : 'Mark as read in Teams';
  return (
    <>
      {state === 'refused' && <span role="alert">Teams refused the change.</span>}
      <Button
        size="compact"
        variant="ghost"
        aria-label={label}
        disabled={state === 'busy'}
        onClick={async () => {
          setState('busy');
          try {
            const result = await brief().teamsAction({
              accountKey: account,
              attempt: crypto.randomUUID(),
              action: { kind: 'read', conversation, read: !read },
            });
            if (result === 'confirmed') {
              setState('ready');
              refresh();
            } else setState(typeof result === 'string' ? result : 'uncertain');
          } catch {
            setState('uncertain');
          }
        }}
      >
        {read ? 'Mark unread' : 'Mark read'}
      </Button>
    </>
  );
}
