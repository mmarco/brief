import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ACCOUNTS } from '../../../preview/data/cast';
import { ChatSourceLogo } from './ChatSourceLogo';
import { SlackThreadSummary } from './SlackThreadSummary';
import { ThreadFollowButton } from './ThreadFollowButton';

const meta = { title: 'Components/Chat/Thread Controls' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const Sources: Story = {
  render: () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
      <ChatSourceLogo source="slack" size={24} />
      <ChatSourceLogo source="whatsapp" size={24} />
      <ChatSourceLogo source="imessage" size={24} />
    </div>
  ),
};

export const DiscussionSummary: Story = {
  render: () => (
    <SlackThreadSummary
      summary={{ held: 3, people: ['Maya Chen', 'Jonas Berg'], lastReplyAt: Date.now() - 30 * 60_000 }}
      count={3}
      onOpen={(trigger) => trigger.focus()}
    />
  ),
};

export const PartialDiscussion: Story = {
  render: () => (
    <SlackThreadSummary
      summary={{ held: 12, people: ['Maya Chen', 'Jonas Berg', 'Priya Nair'], lastReplyAt: Date.now() - 86_400_000 }}
      count={12}
      incomplete
      onOpen={(trigger) => trigger.focus()}
    />
  ),
};

export const FollowDiscussion: Story = {
  parameters: { briefHandlers: { setChatFollow: () => undefined } },
  render: () => {
    function Example(): JSX.Element {
      const [followed, setFollowed] = useState(false);
      return (
        <ThreadFollowButton
          discussion={{
            source: 'slack',
            accountId: ACCOUNTS.slack.id,
            nativeConversationId: 'storybook-atlas-channel',
            parentId: 'story-parent',
          }}
          followed={followed}
          onCommitted={setFollowed}
        />
      );
    }
    return <Example />;
  },
};
