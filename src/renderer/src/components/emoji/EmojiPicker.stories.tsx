import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from '../ui/button';
import { EmojiPicker } from './EmojiPicker';

function Example(): JSX.Element {
  const [picked, setPicked] = useState('');
  return (
    <div style={{ minHeight: 360 }}>
      <EmojiPicker
        trigger={<Button variant="secondary">Choose emoji</Button>}
        onPick={(emoji) => setPicked('char' in emoji ? emoji.char : emoji.custom)}
      />
      {picked && <p>Selected: {picked}</p>}
    </div>
  );
}

const meta = { title: 'Components/Emoji/Picker', component: EmojiPicker } satisfies Meta<typeof EmojiPicker>;
export default meta;
type Story = StoryObj;

export const BrowseAndSearch: Story = { render: () => <Example /> };
