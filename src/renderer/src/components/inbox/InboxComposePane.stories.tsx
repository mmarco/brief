import type { Meta, StoryObj } from '@storybook/react-vite';
import { mailComposerHandlers, storyMailAccount } from '../../../preview/featureFixtures';
import { InboxComposePane } from './InboxComposePane';

const meta = {
  title: 'Components/Inbox/Compose Pane',
  component: InboxComposePane,
  parameters: { layout: 'fullscreen', briefHandlers: mailComposerHandlers() },
} satisfies Meta<typeof InboxComposePane>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NewMessage: Story = {
  args: {
    draft: null,
    resume: null,
    choice: { kind: 'source', source: 'gmail', accountId: storyMailAccount.accountId },
    choiceReady: true,
    gmailAccounts: [{ accountId: storyMailAccount.accountId, label: 'Gmail', address: storyMailAccount.address }],
    onClosed: () => {},
  },
};
