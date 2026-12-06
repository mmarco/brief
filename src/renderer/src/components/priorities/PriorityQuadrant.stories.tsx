import { useState } from 'react';
import { DndContext } from '@dnd-kit/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Priority } from '../../../../shared/web/types/priorities';
import { PRIORITIES } from '../../../preview/data/priorities';
import { PriorityQuadrant } from './PriorityQuadrant';

const meta = {
  title: 'Components/Priorities/PriorityQuadrant',
  component: PriorityQuadrant,
} satisfies Meta<typeof PriorityQuadrant>;
export default meta;
type Story = StoryObj;

function EditableQuadrant(): JSX.Element {
  const [priorities, setPriorities] = useState<Priority[]>(PRIORITIES.filter((item) => item.quadrant === 1));
  return (
    <DndContext>
      <PriorityQuadrant
        quadrant={1}
        priorities={priorities}
        onEditText={async (id, text) => {
          const next = { ...priorities.find((item) => item.id === id)!, text };
          setPriorities((current) => current.map((item) => (item.id === id ? next : item)));
          return { ok: true, priority: next };
        }}
        onRemove={async (id) => {
          setPriorities((current) => current.filter((item) => item.id !== id));
          return { ok: true };
        }}
        onAdd={async (quadrant, text) => {
          const next: Priority = {
            ...PRIORITIES[0]!,
            id: `story-priority-${Date.now()}`,
            quadrant,
            rank: priorities.length,
            text,
            todayMarkedAt: null,
          };
          setPriorities((current) => [...current, next]);
          return { ok: true, priority: next };
        }}
        onSetToday={async (id, marked) => {
          setPriorities((current) =>
            current.map((item) => (item.id === id ? { ...item, todayMarkedAt: marked ? Date.now() : null } : item)),
          );
          return { ok: true };
        }}
      />
    </DndContext>
  );
}

export const Example: Story = { render: () => <EditableQuadrant /> };
