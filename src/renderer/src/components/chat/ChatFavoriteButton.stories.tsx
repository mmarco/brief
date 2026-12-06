import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatFavoriteButton } from './ChatFavoriteButton';
import { discussionHandlers, conversation } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatFavoriteButton',
  component: ChatFavoriteButton,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatFavoriteButton>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { target: { kind: 'conversation', conversation } } };
