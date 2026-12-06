import type { Meta, StoryObj } from '@storybook/react-vite';
import { SlackSendStatus } from './SlackSendStatus';
import { discussionHandlers, slackAttempt } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/SlackSendStatus',
  component: SlackSendStatus,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof SlackSendStatus>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    attempts: [slackAttempt],
    draftId: 'draft',
    draftRevision: 2,
    draftVersion: 2,
    busy: false,
    onRetry: () => {},
    onCheck: () => {},
    onCancel: () => {},
    onPrepareResend: async () => null,
    onResend: () => {},
  },
};
