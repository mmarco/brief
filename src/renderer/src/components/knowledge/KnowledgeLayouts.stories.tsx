import type { Meta, StoryObj } from '@storybook/react-vite';
import { MessageDisclosure } from './KnowledgeLayouts';

const meta = {
  title: 'Components/Knowledge/Message files',
  component: MessageDisclosure,
  args: {
    expanded: false,
    images: [],
    toggle: () => {},
    row: {
      key: { kind: 'attachment', recordId: 'message', attachmentId: 'invoice' },
      title: 'Invoice.pdf',
      messageGroup: { key: 'message', count: 2, heading: 'December invoices', thumbnailIds: [] },
      source: 'gmail',
      accountId: 'work',
      accountLabel: 'Work',
      timestamp: null,
      from: 'Jamie',
      detail: null,
      fileType: 'document',
      availability: 'local',
      sizeBytes: 1024,
      starred: false,
    },
  },
} satisfies Meta<typeof MessageDisclosure>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Collapsed: Story = {};
export const Expanded: Story = { args: { expanded: true } };
