import type { Meta, StoryObj } from '@storybook/react-vite';
import { LevelMark } from './LevelMark';

const meta = { title: 'Components/People/Attention Level', component: LevelMark } satisfies Meta<typeof LevelMark>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Forward: Story = { args: { level: 'forward', labelled: true } };
export const Usual: Story = { args: { level: 'usual', labelled: true } };
export const Quiet: Story = { args: { level: 'quiet', labelled: true } };
