import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { RowPerson } from '../../../../shared/web/sourceInspection';
import { INBOX_ROWS } from '../../../preview/data/records';
import { InboxPriorityDoneButton, InboxPriorityGroupHeader } from './InboxPriorityGroupHeader';
import { InboxDoneButton, InboxUndoDoneButton } from './InboxQuickActions';
import { SharedCardBody } from './InboxRow';
import { InboxRowStar, StarGlyph } from './InboxStar';

const meta = { title: 'Components/Inbox/Row Parts' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const SharedSenderCard: Story = {
  render: () => {
    const who: RowPerson = {
      kind: 'person',
      name: 'Design desk',
      to: false,
      more: 0,
      contact: null,
      identity: 'design@example.test',
      shared: {
        label: 'Design desk',
        holders: [
          { id: 'preview-contact-maya', name: 'Maya Chen' },
          { id: 'preview-contact-jonas', name: 'Jonas Berg' },
        ],
      },
    };
    return (
      <div style={{ maxWidth: 380 }}>
        <SharedCardBody who={who} />
      </div>
    );
  },
};

function PriorityDoneExample(): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <InboxPriorityGroupHeader
      group={{ id: 'atlas-review', text: 'Review the Atlas plan', today: true }}
      unreadCount={2}
      trailing={
        <InboxPriorityDoneButton
          count={3}
          expanded={expanded}
          groupId="atlas-review"
          onToggle={() => setExpanded((current) => !current)}
        />
      }
    />
  );
}
export const PriorityDoneCount: Story = {
  name: 'Unread count and Done on hover or focus',
  render: () => <PriorityDoneExample />,
};

function DoneExample(): JSX.Element {
  const [done, setDone] = useState(false);
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
      {done ? (
        <InboxUndoDoneButton rowName="Maya Chen, Atlas review" onUndo={() => setDone(false)} />
      ) : (
        <InboxDoneButton rowName="Maya Chen, Atlas review" onDone={() => setDone(true)} />
      )}
      <span>{done ? 'Done for now' : 'Needs your attention'}</span>
    </div>
  );
}
export const DoneAndUndo: Story = { render: () => <DoneExample /> };

export const RowStar: Story = {
  parameters: { briefHandlers: { setInboxStar: () => undefined } },
  render: () => (
    <InboxRowStar conversation={INBOX_ROWS[0]!.conversation} origins={[]} starred={false}>
      {(control) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>{control} Atlas review</span>
      )}
    </InboxRowStar>
  ),
};

export const StarGlyphs: Story = {
  render: () => (
    <div style={{ display: 'flex', gap: 12 }}>
      <StarGlyph filled={false} />
      <StarGlyph filled />
    </div>
  ),
};
