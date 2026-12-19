import type { Meta, StoryObj } from '@storybook/react-vite';
import { mailComposerHandlers, storyMailAccount, storyMailSession } from '../../../preview/featureFixtures';
import { MailComposer } from './MailComposer';

const target = { kind: 'new', accountId: storyMailAccount.accountId } as const;

const meta = {
  title: 'Components/Compose/Mail Composer',
  component: MailComposer,
  parameters: { layout: 'fullscreen', briefHandlers: mailComposerHandlers() },
} satisfies Meta<typeof MailComposer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NewMessage: Story = {
  args: { target, placement: 'pane', account: storyMailAccount, onClosed: () => {}, autoFocus: false },
};
export const WithAttachment: Story = {
  args: { target, placement: 'pane', account: storyMailAccount, onClosed: () => {}, autoFocus: false },
  parameters: { briefHandlers: mailComposerHandlers(true) },
};
export const CompactBox: Story = {
  args: { target, placement: 'box', account: storyMailAccount, onClosed: () => {}, autoFocus: false },
};

export const Sending: Story = {
  args: NewMessage.args,
  parameters: {
    briefHandlers: {
      ...mailComposerHandlers(),
      composeOpen: () => {
        const session = storyMailSession(target);
        return { ...session, status: { ...session.status, state: 'sending', attemptId: 'story-send' } };
      },
    },
  },
};
