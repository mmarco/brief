import type { Meta, StoryObj } from '@storybook/react-vite';
import { WhatsappMentionPicker } from './WhatsappMentionPicker';
import { discussionHandlers } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/WhatsappMentionPicker',
  component: WhatsappMentionPicker,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof WhatsappMentionPicker>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { accountId: 'preview-whatsapp', onChoose: () => {}, onClose: () => {} },
};
