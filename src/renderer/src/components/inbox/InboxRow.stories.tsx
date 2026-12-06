import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { RECORDS } from '../../../preview/data/records';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { InboxRow } from './InboxRow';
import { InboxSenderCard } from './InboxSenderCard';

const mail = RECORDS.find((item) => item.source === 'gmail' && item.unread);
const chat = RECORDS.find((item) => item.source === 'slack' && item.unread);
if (!mail || !chat) throw new Error('The Inbox row stories need the fictional mail and chat records.');

function RowExample({
  row,
  initialSelected = false,
  initialUnread = false,
  done = false,
  sender = false,
}: {
  row: InspectionItem;
  initialSelected?: boolean;
  initialUnread?: boolean;
  done?: boolean;
  sender?: boolean;
}): JSX.Element {
  const [selected, setSelected] = useState(initialSelected);
  const [unread, setUnread] = useState(initialUnread);
  const [complete, setComplete] = useState(done);
  const [cardOpen, setCardOpen] = useState(false);
  return (
    <div style={{ maxWidth: 780, padding: 16 }}>
      <InboxRow
        row={row}
        selected={selected}
        unread={unread}
        onSelect={() => setSelected((value) => !value)}
        cards={{ read: async () => null }}
        className={complete ? 'inbox-row--done' : ''}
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
