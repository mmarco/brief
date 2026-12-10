import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { RECORDS } from '../../../preview/data/records';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { InboxRow } from './InboxRow';
import { InboxSenderCard } from './InboxSenderCard';
import '../../styles/inbox.css';

const mail = RECORDS.find((item) => item.source === 'gmail' && item.unread);
const chat = RECORDS.find((item) => item.source === 'slack' && item.unread);
if (!mail || !chat) throw new Error('The Inbox row stories need the fictional mail and chat records.');

function RowExample({
  row,
  initialSelected = false,
  initialUnread = false,
  done = false,
  sender = false,
  prioritySummary,
  width = 780,
}: {
  row: InspectionItem;
  initialSelected?: boolean;
  initialUnread?: boolean;
  done?: boolean;
  sender?: boolean;
  prioritySummary?: { summary: string; compact?: string; version: string; loadOriginal: () => Promise<string | null> };
  width?: number;
}): JSX.Element {
  const [selected, setSelected] = useState(initialSelected);
  const [unread, setUnread] = useState(initialUnread);
  const [complete, setComplete] = useState(done);
  const [cardOpen, setCardOpen] = useState(false);
  return (
    <div style={{ maxWidth: width, padding: 16 }}>
      <ol className="brief-inbox__list">
        <li>
          <div className="brief-inbox__item">
            <InboxRow
              row={row}
              prioritySummary={prioritySummary}
              selected={selected}
              unread={unread}
              onSelect={() => setSelected((value) => !value)}
              cards={{ read: async () => null }}
              className={`record-row brief-inbox__row${complete ? ' inbox-row--done' : ''}`}
              messageCount={3}
              readAction={{ onToggle: () => setUnread((value) => !value) }}
              {...(sender
                ? {
                    senderCard: {
                      open: cardOpen,
                      onOpenChange: setCardOpen,
                      card: (
                        <InboxSenderCard
                          source="gmail"
                          place="Work · alex@northwind.example"
                          contact={null}
                          contactName="Maya Chen"
                          onSave={async () => {}}
                          onReset={async () => {}}
                        />
                      ),
                    },
                  }
                : {})}
              {...(complete ? { doneMark: { onUndo: () => setComplete(false) } } : {})}
            />
          </div>
        </li>
      </ol>
    </div>
  );
}

const meta = {
  title: 'Components/Inbox/Inbox Row',
  component: InboxRow,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof InboxRow>;
export default meta;
type Story = StoryObj;

export const UnreadMail: Story = { render: () => <RowExample row={mail} initialUnread /> };
export const SelectedMail: Story = { render: () => <RowExample row={mail} initialSelected /> };
export const Chat: Story = { render: () => <RowExample row={chat} /> };
export const Done: Story = { render: () => <RowExample row={mail} done /> };
export const SenderPreview: Story = { render: () => <RowExample row={mail} sender /> };
export const GeneratedSummary: Story = {
  render: () => (
    <RowExample
      row={mail}
      prioritySummary={{
        summary: 'Move the Q3 launch sync to Thursday morning so the team can finish the design review on Wednesday.',
        compact: 'Move the Q3 sync to Thursday.',
        version: 'fixture-v1',
        loadOriginal: async () => 'Can we move the Q3 launch sync to Thursday? Design review runs long on Wednesday.',
      }}
    />
  ),
};
export const NarrowOriginalOnHover: Story = {
  parameters: {
    docs: {
      description: {
        story:
          'At a narrow width, the original stays on one clipped line during hover or focus. The summary keeps its resting height if it wraps.',
      },
    },
  },
  render: () => (
    <RowExample
      row={mail}
      width={360}
      prioritySummary={{
        summary: 'Move the Q3 launch sync to Thursday morning so the team can finish the design review on Wednesday.',
        compact: 'Move the Q3 sync to Thursday.',
        version: 'fixture-v1',
        loadOriginal: async () =>
          'Can we move the Q3 launch sync to Thursday?\nDesign review runs long on Wednesday.\nPriya is out until Thursday morning.\nIf that does not work I can do Friday 9am instead.',
      }}
    />
  ),
};
