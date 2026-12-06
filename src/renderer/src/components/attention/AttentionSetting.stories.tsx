import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { AttentionLevel } from '../../../../shared/web/attention';
import { AttentionSetting } from './AttentionSetting';

function Example({ explicit = false, disabled = false }: { explicit?: boolean; disabled?: boolean }): JSX.Element {
  const [value, setValue] = useState<AttentionLevel>('priorities');
  return (
    <AttentionSetting
      label="Maya Chen"
      value={value}
      provenance="From your People rule"
      explicit={explicit}
      disabled={disabled}
      onSave={async (next) => setValue(next)}
      onReset={async () => setValue('priorities')}
    />
  );
}

const meta = { title: 'Components/Attention/Setting', component: AttentionSetting } satisfies Meta<
  typeof AttentionSetting
>;
export default meta;
type Story = StoryObj;

export const Inherited: Story = { render: () => <Example /> };
export const Explicit: Story = { render: () => <Example explicit /> };
export const Disabled: Story = { render: () => <Example disabled /> };
