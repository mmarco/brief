import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { MessageReactions, ReactionGlyph, ReactionNoteLine, ReactionPicker } from './MessageReactions';
import { Button } from '../ui/button';
import type { ReactionEmoji } from '../../../../shared/web/messageReactions';
import { readerExamples } from '../../../preview/data/readerExamples';
const meta = { title: 'Components/Readers/MessageReactions', component: MessageReactions } satisfies Meta<
  typeof MessageReactions
>;
export default meta;
type Story = StoryObj<typeof meta>;
function PickerExample() {
  const [picked, setPicked] = useState<ReactionEmoji | null>(null);
  return (
    <>
      <ReactionPicker
        source="whatsapp"
        accountId="preview-whatsapp"
        trigger={<Button>React to message</Button>}
        onPick={setPicked}
      />
      {picked && (
        <ReactionNoteLine
          glyph={<ReactionGlyph emoji={picked} />}
          text="Selected reaction"
          onDismiss={() => setPicked(null)}
        />
      )}
    </>
  );
}
export const Picker = { render: () => <PickerExample /> };
export const Unconfirmed = {
  render: () => (
    <ReactionNoteLine
      glyph={<ReactionGlyph emoji={{ char: '👍' }} />}
      text="The source has not confirmed your reaction."
    />
  ),
};
export const Slack: Story = {
  args: {
    detail: {
      ...readerExamples.slack,
      reactions: [
        { emoji: 'wave', by: ['You', 'Ada'], count: 2, self: true },
        { emoji: 'eyes', by: ['Ben'], count: 1, self: false },
      ],
    },
  },
};
