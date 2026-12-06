import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { PageControls } from './PageControls';

function Example({ total = 132 }: { total?: number | null }): JSX.Element {
  const [index, setIndex] = useState(0);
  const size = 25;
  const remaining = total === null ? size : Math.max(0, total - index * size);
  return (
    <PageControls
      index={index}
      pageSize={size}
      rowCount={Math.min(size, remaining)}
      total={total}
      hasNext={total === null ? index < 3 : remaining > size}
      hasPrevious={index > 0}
      loading={false}
      label="Inbox messages"
      noun="messages"
      onPrevious={() => setIndex((value) => Math.max(0, value - 1))}
      onNext={() => setIndex((value) => value + 1)}
    />
  );
}

const meta = { title: 'Components/Navigation/Page Controls', component: PageControls } satisfies Meta<
  typeof PageControls
>;
export default meta;
type Story = StoryObj;

export const CountedPages: Story = { render: () => <Example /> };
export const UnknownTotal: Story = { render: () => <Example total={null} /> };
