import type { Meta, StoryObj } from '@storybook/react-vite';
import { WhatsappSendControls } from './WhatsappSendControls';
import { discussionHandlers, whatsappBatch } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/WhatsappSendControls',
  component: WhatsappSendControls,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof WhatsappSendControls>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    batches: [whatsappBatch],
    busy: false,
    check: () => {},
    retry: () => {},
    sendRemaining: () => {},
    cancel: () => {},
    repeatUncertain: () => {},
    resolveGroup: () => {},
  },
};
