import type { Meta, StoryObj } from '@storybook/react-vite';
import { StatusMark } from './StatusMark';

const meta = { title: 'Components/Status/Status Mark', component: StatusMark } satisfies Meta<typeof StatusMark>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = { args: { kind: 'on', children: 'Connected' } };
export const Checking: Story = { args: { kind: 'busy', children: 'Checking' } };
export const NeedsAction: Story = { args: { kind: 'need', children: 'Permission needed' } };
export const Error: Story = { args: { kind: 'err', children: 'Unavailable' } };
