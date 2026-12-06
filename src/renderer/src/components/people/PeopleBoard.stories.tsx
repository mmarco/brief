import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { AttentionLevel } from '../../../../shared/web/attention';
import { AttentionBoard, LevelMenu } from './PeopleBoard';

const meta = { title: 'Components/People/AttentionBoard', component: AttentionBoard } satisfies Meta<
  typeof AttentionBoard
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    review: { newSenders: 1, samePerson: 0, suggestedGroups: 0, total: 1, incomplete: false },
    focus: null,
    toolbarStart: null,
    notice: null,
    onFocus: () => {},
    onSaved: () => {},
    onMessage: () => {},
  },
};
function MoveMenu(): JSX.Element {
  const [level, setLevel] = useState<AttentionLevel>('priorities');
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
      <LevelMenu name="Design team" current={level} onChoose={setLevel} />
      <span role="status">Design team: {level}</span>
    </div>
  );
}
export const MoveLevel: StoryObj = { render: () => <MoveMenu /> };
