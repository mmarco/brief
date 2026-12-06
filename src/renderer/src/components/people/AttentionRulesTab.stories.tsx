import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttentionRulesTab } from './AttentionRulesTab';
import { MessageTypeBoard } from './MessageTypesBoard';

const meta = {
  title: 'Components/People/AttentionRulesTab',
  component: AttentionRulesTab,
} satisfies Meta<typeof AttentionRulesTab>;
export default meta;
type Story = StoryObj;

function SelectableRules(): JSX.Element {
  const [rules, setRules] = useState<'people' | 'messages'>('people');
  return (
    <AttentionRulesTab
      rules={rules}
      review={{ newSenders: 1, samePerson: 0, suggestedGroups: 0, total: 1, incomplete: false }}
      focus={null}
      onRules={setRules}
      onFocus={() => undefined}
      messageTypes={(props) => <MessageTypeBoard {...props} />}
    />
  );
}

export const Example: Story = { render: () => <SelectableRules /> };
