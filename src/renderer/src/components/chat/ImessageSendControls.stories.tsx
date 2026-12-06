import type { Meta, StoryObj } from '@storybook/react-vite';
import { ImessageSendControls } from './ImessageSendControls';
import { discussionHandlers, smsBatch } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ImessageSendControls',
  component: ImessageSendControls,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ImessageSendControls>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    destinationLabel: 'Alex',
    batches: [smsBatch],
    busy: false,
    check: () => {},
    retry: () => {},
    sendRemaining: () => {},
    cancel: () => {},
    repeatUncertain: () => {},
  },
};
