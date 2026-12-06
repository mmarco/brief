import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Priority } from '../../../../shared/web/types/priorities';
import { PRIORITIES } from '../../../preview/data/priorities';
import { PriorityLine } from './PriorityLine';

const meta = {
  title: 'Components/Priorities/PriorityLine',
  component: PriorityLine,
} satisfies Meta<typeof PriorityLine>;
export default meta;
type Story = StoryObj;

function EditableLine(): JSX.Element {
  const [priority, setPriority] = useState<Priority>(PRIORITIES[0]!);
  const [removed, setRemoved] = useState(false);
  return removed ? (
    <p role="status">Priority removed.</p>
  ) : (
    <ul style={{ maxWidth: 600 }}>
      <PriorityLine
        priority={priority}
        quadrantTitle="Urgent and important"
        onEditText={async (id, text) => {
          const next = { ...priority, id, text };
          setPriority(next);
          return { ok: true, priority: next };
        }}
        onRemove={async () => {
          setRemoved(true);
          return { ok: true };
        }}
        onSetToday={async (_, marked) => {
          setPriority((current) => ({ ...current, todayMarkedAt: marked ? Date.now() : null }));
          return { ok: true };
        }}
      />
    </ul>
  );
}

export const Example: Story = { render: () => <EditableLine /> };
