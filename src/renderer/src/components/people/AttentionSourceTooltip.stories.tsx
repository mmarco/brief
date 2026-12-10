import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttentionSourceTooltip } from './AttentionSourceTooltip';
import { Button } from '../ui/button';

const meta = { title: 'Components/People/AttentionSourceTooltip', component: AttentionSourceTooltip } satisfies Meta<
  typeof AttentionSourceTooltip
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    contactId: 'preview-contact-maya',
    displayName: 'Maya Chen',
    mode: 'current',
    children: <Button type="button">Attention source</Button>,
  },
};
