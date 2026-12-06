import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ContactReplyChannel } from '../../../../shared/web/types';
import { ACCOUNTS } from '../../../preview/data/cast';
import { ReplyChannelPicker } from './ReplyChannelPicker';

const channels: ContactReplyChannel[] = [
  {
    source: 'gmail',
    accountId: ACCOUNTS.gmail.id,
    accountLabel: ACCOUNTS.gmail.label,
    address: 'maya@northwind.example',
    label: 'maya@northwind.example',
    conversation: null,
    lastUsedAt: Date.now() - 86_400_000,
    chosenAt: null,
    draftRef: null,
  },
  {
    source: 'slack',
    accountId: ACCOUNTS.slack.id,
    accountLabel: ACCOUNTS.slack.label,
    address: 'U-MAYA',
    label: '@maya',
    conversation: { source: 'slack', accountId: ACCOUNTS.slack.id, nativeConversationId: 'D-MAYA' },
    lastUsedAt: Date.now() - 3_600_000,
    chosenAt: null,
    draftRef: null,
  },
];

function Example(): JSX.Element {
  const [selected, setSelected] = useState(channels[0]!);
  return <ReplyChannelPicker firstName="Maya" channels={channels} selected={selected} onChoose={setSelected} />;
}

const meta = { title: 'Components/Contacts/Reply Channel Picker', component: ReplyChannelPicker } satisfies Meta<
  typeof ReplyChannelPicker
>;
export default meta;
type Story = StoryObj;

export const ChooseChannel: Story = { render: () => <Example /> };
