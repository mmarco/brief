import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttentionConversationRules } from './AttentionConversationRules';

const meta = {
  title: 'Components/Attention/Conversation rules',
  component: AttentionConversationRules,
  parameters: {
    productionOwner: 'src/renderer/src/components/attention/AttentionConversationRules.tsx',
    briefHandlers: {
      listAttentionConversations: () => ({ rows: [], nextCursor: null, generation: 'fictional', incomplete: false }),
    },
  },
} satisfies Meta<typeof AttentionConversationRules>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Rules: Story = {};
