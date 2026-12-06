import type { Meta, StoryObj } from '@storybook/react-vite';
import { WhatsappGroupSelector } from './WhatsappGroupSelector';
import { discussionHandlers } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/WhatsappGroupSelector',
  component: WhatsappGroupSelector,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof WhatsappGroupSelector>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { accountId: 'preview-whatsapp', busy: false, onChoose: () => {} },
};
