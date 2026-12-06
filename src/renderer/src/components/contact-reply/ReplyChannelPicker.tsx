/**
 * The reply box's channel picker (add-contact-ask-and-reply D148, D150): a secondary control naming the channel the
 * box writes on, and a menu of every channel Brief can write to this Contact on. Each row names the source, the
 * account when the source has two or more, and the address, handle or number it writes to.
 */
import type { ContactReplyChannel } from '../../../../shared/web/types';
import { ChatSourceLogo } from '../chat/ChatSourceLogo';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';

/** One channel per source account, as `contactReplyChannels` returns them. */
export const replyChannelKey = (channel: Pick<ContactReplyChannel, 'source' | 'accountId'>): string =>
  `${channel.source}\n${channel.accountId}`;

const SOURCE_NAMES: Record<ContactReplyChannel['source'], string> = {
  slack: 'Slack DM',
  whatsapp: 'WhatsApp',
  imessage: 'iMessage',
  gmail: 'Gmail',
  'apple-mail': 'Apple Mail',
  'outlook-mail': 'Outlook',
};

/** The source as the channel sends on it; a Messages channel is named by its service. */
export function replySourceName(channel: ContactReplyChannel): string {
  return channel.source === 'imessage' && channel.imessageService === 'sms' ? 'SMS' : SOURCE_NAMES[channel.source];
}

export function ReplyChannelPicker({
  firstName,
  channels,
  selected,
  onChoose,
}: {
  firstName: string;
  channels: readonly ContactReplyChannel[];
  selected: ContactReplyChannel;
  onChoose: (channel: ContactReplyChannel) => void;
}): JSX.Element {
  const accountsOf = (source: ContactReplyChannel['source']): number =>
    channels.filter((channel) => channel.source === source).length;
  const accountOf = (channel: ContactReplyChannel): string =>
    accountsOf(channel.source) > 1 ? ` · ${channel.accountLabel}` : '';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="secondary"
          size="compact"
          className="contact-reply-picker"
          aria-label={`Reply on ${replySourceName(selected)} · ${selected.accountLabel} · ${selected.label}. Choose another channel`}
        >
          <ChatSourceLogo source={selected.source} />
          {/* The channel, as a chip (align-contact-page-with-mocks #10); the address is in the menu and the label. */}
          <span className="contact-reply-picker__label">{replySourceName(selected)}</span>
          <Icon name="expand_more" size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="contact-reply-menu">
        <DropdownMenuLabel className="contact-reply-menu__heading">Reply to {firstName} on</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={replyChannelKey(selected)}
          onValueChange={(key) => {
            const next = channels.find((channel) => replyChannelKey(channel) === key);
            if (next) onChoose(next);
          }}
        >
          {channels.map((channel) => (
            <DropdownMenuRadioItem
              key={replyChannelKey(channel)}
              value={replyChannelKey(channel)}
              className="contact-reply-menu__row"
            >
              <ChatSourceLogo source={channel.source} />
              <span className="contact-reply-menu__source">
                {replySourceName(channel)}
                {accountOf(channel)}
              </span>
              <span className="contact-reply-menu__address">{channel.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
