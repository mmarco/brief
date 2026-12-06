import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttentionPreviewRail } from './AttentionPreviewRail';

const meta = { title: 'Components/People/AttentionPreviewRail', component: AttentionPreviewRail } satisfies Meta<
  typeof AttentionPreviewRail
>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { version: 1, marks: true, onMoved: () => {} } };
