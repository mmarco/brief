import * as Menu from '@radix-ui/react-dropdown-menu';
import { RootLink as Link } from '../NavigationLink.js';
import { CHAT_SOURCES, type ChatSource } from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';
import { ChatSourceLogo } from './ChatSourceLogo';
export const CHAT_SOURCE_LABELS = { slack: 'Slack', whatsapp: 'WhatsApp', imessage: 'iMessage' };
export const chatSettingsHref = (source: ChatSource): string => `/settings/${source === 'imessage' ? 'apple' : source}`;
export function ChatSourceSelector(): JSX.Element {
  const { navigation, summaries, choose } = useChatState();
  const toggle = (source: ChatSource) => {
    // The hidden accounts travel with the choice; main drops those of a source that is no longer selected.
    if (navigation.sources.includes(source))
      return void choose({ ...navigation, sources: navigation.sources.filter((s) => s !== source) });
    // Selecting a source shows all of its accounts, also when the state shown still holds one of its hidden ids.
    const own = new Set(summaries.filter((s) => s.source === source && s.accountId).map((s) => s.accountId!));
    void choose({
      ...navigation,
      sources: [...navigation.sources, source],
      hiddenAccountIds: navigation.hiddenAccountIds.filter((id) => !own.has(id)),
    });
  };
  const shown = CHAT_SOURCES.filter((s) => navigation.sources.includes(s));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="chat-source-picker" aria-label="Manage sources" title="Manage sources">
          <span className="chat-source-stack">
            {shown.map((s) => (
              <ChatSourceLogo source={s} key={s} />
            ))}
          </span>
          {/* The source marks are the trigger. With no source selected there is no mark, so a chevron keeps the
              control visible. */}
          {shown.length === 0 && <Icon name="expand_more" size={16} />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="chat-source-menu" sideOffset={8} align="end">
        <Menu.Label className="chat-source-menu__heading">Show sources</Menu.Label>
        {(['slack', 'teams', 'whatsapp', 'imessage'] as const).map((source) =>
          source === 'teams' ? (
            <Menu.CheckboxItem
              key={source}
              disabled
              checked={false}
              className="chat-source-menu__choice"
              title="MS Teams is not available yet"
            >
              <ChatSourceLogo source="teams" />
              <span>MS Teams</span>
              <span className="chat-source-menu__check">Soon</span>
            </Menu.CheckboxItem>
          ) : (
            <Menu.CheckboxItem
              key={source}
              className="chat-source-menu__choice"
              checked={navigation.sources.includes(source)}
              onCheckedChange={() => toggle(source)}
              onSelect={(e) => e.preventDefault()}
            >
              <ChatSourceLogo source={source} />
              <span>{CHAT_SOURCE_LABELS[source]}</span>
              <Menu.ItemIndicator className="chat-source-menu__check">
                <Icon name="check" size={16} />
              </Menu.ItemIndicator>
            </Menu.CheckboxItem>
          ),
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault();
            void choose({ ...navigation, sources: [...CHAT_SOURCES], hiddenAccountIds: [] });
          }}
        >
          Show all
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault();
            void choose({ ...navigation, sources: [], hiddenAccountIds: [] });
          }}
        >
          Show none
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/chat/sources">Accounts and imports</Link>
        </DropdownMenuItem>
        {!summaries.some((s) => s.accountId) && (
          <Menu.Label className="chat-source-menu__heading">Connect a source in Settings</Menu.Label>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
