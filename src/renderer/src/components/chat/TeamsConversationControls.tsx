/**
 * The Teams controls of the shared conversation header (unify-teams-shared-surfaces D5): Conversation details with the
 * local attention rule and the observed participants, and the explicit provider read action of a chat. The read action
 * is the only control that changes read state in Teams, and it sends only when the user selects it.
 */
import type { SourceConversation } from '../../../../shared/web/chat';
import type { TeamsView } from '../../../../shared/web/teamsView';
import { brief } from '../../lib/brief';
import { AttentionSetting } from '../attention/AttentionSetting';
import { ContactProfileHover } from '../ContactProfileHover';
import { ContactOrigin, DrilldownLink } from '../NavigationLink';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { TeamsReadAction } from './TeamsMessageActions';
import { useTeamsChat } from './teamsChat';

export function TeamsConversationControls({ conversation }: { conversation: SourceConversation }): JSX.Element | null {
  const chat = useTeamsChat();
  const view = chat?.view;
  if (!chat || !view || !chat.conversation) return null;
  const save = async (level: NonNullable<TeamsView['attention']> | null): Promise<void> => {
    await brief().setTeamsAttention(chat.accountKey, conversation.nativeConversationId, level);
    chat.refresh();
  };
  return (
    <>
      {view.participants && (
        <Popover>
          <PopoverTrigger asChild>
            <Button size="compact" variant="ghost" aria-label="Conversation details" title="Conversation details">
              <Icon name="info" size={18} />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="teams-details" aria-label="Conversation details">
            <AttentionSetting
              label="Conversation attention"
              heading="Conversation attention"
              value={view.attention ?? 'priorities'}
              explicit={view.attention != null}
              provenance={view.attention ? 'Saved in Brief for this conversation' : 'No conversation rule'}
              onSave={save}
              onReset={() => save(null)}
            />
            <h3>Observed participants</h3>
            <p>Full roster unavailable</p>
            <ul>
              {view.participants.members.map((member) => (
                <li key={member.nativeId}>
                  {member.contactId ? (
                    <ContactOrigin.Provider value={conversation}>
                      <ContactProfileHover
                        interactiveChild
                        contacts={[{ id: member.contactId, displayName: member.name }]}
                      >
                        <DrilldownLink to={'/contact/' + encodeURIComponent(member.contactId)}>
                          {member.name}
                        </DrilldownLink>
                      </ContactProfileHover>
                    </ContactOrigin.Provider>
                  ) : (
                    member.name
                  )}
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
      {chat.conversation.kind !== 'channel' && view.permissions?.read !== undefined && (
        <TeamsReadAction
          account={chat.accountKey}
          conversation={conversation.nativeConversationId}
          read={view.permissions.read}
          refresh={chat.refresh}
        />
      )}
    </>
  );
}
