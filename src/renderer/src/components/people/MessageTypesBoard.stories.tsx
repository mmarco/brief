import type { Meta, StoryObj } from '@storybook/react-vite';
import { MessageTypeBoard } from './MessageTypesBoard';

const meta = { title: 'Components/People/MessageTypeBoard', component: MessageTypeBoard } satisfies Meta<
  typeof MessageTypeBoard
>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { toolbarStart: null, notice: null, onSaved: () => {} } };
