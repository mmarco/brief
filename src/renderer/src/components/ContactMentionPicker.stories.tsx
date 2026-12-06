import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReactNode } from 'react';
import { ContactMentionChip } from './ContactMentionPicker';

const meta = {
  title: 'Components/Contact mention',
  component: ContactMentionChip,
  args: { label: 'Alex Rivera', remove: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/ContactMentionPicker.tsx' },
} satisfies Meta<typeof ContactMentionChip>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Removable: Story = {};
export const ReadOnly: Story = { render: () => <ContactMentionChip label="Alex Rivera" /> };

/** The chip as useInlineMention draws it over a field's mention token, at the token's measured width. */
function InlineSlot({ width, children }: { width: number; children: ReactNode }): JSX.Element {
  return (
    <div className="inline-mention__layer" style={{ position: 'relative', width: width + 8, height: 26 }}>
      <div className="inline-mention__chip" style={{ left: 4, top: 2, width }}>
        {children}
      </div>
    </div>
  );
}

export const Inline: Story = {
  render: () => (
    <InlineSlot width={148}>
      <ContactMentionChip variant="inline" label="@Eduardo Milagre" remove={() => undefined} />
    </InlineSlot>
  ),
};

export const InlineSelected: Story = {
  render: () => (
    <InlineSlot width={148}>
      <ContactMentionChip variant="inline" selected label="@Eduardo Milagre" remove={() => undefined} />
    </InlineSlot>
  ),
};

export const InlineLongName: Story = {
  render: () => (
    <InlineSlot width={200}>
      <ContactMentionChip
        variant="inline"
        label="@Maria Fernanda Albuquerque de Sousa"
        fullLabel="@Maria Fernanda Albuquerque de Sousa"
        remove={() => undefined}
      />
    </InlineSlot>
  ),
};
