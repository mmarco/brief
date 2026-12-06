import type { Meta, StoryObj } from '@storybook/react-vite';
import { WhatsappGroupCreation } from './WhatsappGroupCreation';
import { discussionHandlers } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/WhatsappGroupCreation',
  component: WhatsappGroupCreation,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof WhatsappGroupCreation>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    name: 'Design team',
    members: ['12025550142@s.whatsapp.net', '12025550143@s.whatsapp.net'],
    busy: false,
    onCreate: () => {},
  },
};
