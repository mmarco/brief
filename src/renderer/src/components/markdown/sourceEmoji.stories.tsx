import type { Meta, StoryObj } from '@storybook/react-vite';
import { SlackReactionEmoji, SourceEmojiImage } from './sourceEmoji';

const meta = {
  title: 'Components/Markdown/Source emoji',
  parameters: { productionOwner: 'src/renderer/src/components/markdown/sourceEmoji.tsx' },
} satisfies Meta<typeof SlackReactionEmoji>;
export default meta;
type Story = StoryObj<typeof meta>;
export const StandardReaction: Story = { render: () => <SlackReactionEmoji name="thumbsup" /> };
export const CustomFallback: Story = { render: () => <SlackReactionEmoji name="fictional_custom" /> };
export const CharacterAlias: Story = { render: () => <SourceEmojiImage name="wave" emoji={{ char: '👋' }} /> };
