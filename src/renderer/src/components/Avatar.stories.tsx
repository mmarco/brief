import type { Meta, StoryObj } from '@storybook/react-vite';
import { Avatar } from './Avatar';

const meta = { title: 'Components/People/Avatar', component: Avatar } satisfies Meta<typeof Avatar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const KnownPerson: Story = { args: { name: 'Maya Chen', uri: null, nameKnown: true, size: 'lg' } };
export const UnknownSender: Story = { args: { name: '+1 555 0142', uri: null, nameKnown: false, size: 'lg' } };
export const ConversationSpeaker: Story = {
  args: { name: 'Jonas Berg', uri: null, nameKnown: true, size: 'sm', round: true },
};
