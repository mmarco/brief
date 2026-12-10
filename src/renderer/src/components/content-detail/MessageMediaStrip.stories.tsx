import type { Meta, StoryObj } from '@storybook/react-vite';
import { MessageMediaStrip } from './MessageMediaStrip';

const meta = {
  title: 'Components/Readers/MessageMediaStrip',
  component: MessageMediaStrip,
} satisfies Meta<typeof MessageMediaStrip>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Local files show preview actions. Files that are not local do not appear. */
export const LocalFiles: Story = {
  args: {
    recordId: 'example-message',
    files: [
      { id: 'plan', filename: 'Quarterly plan.pdf', mimeType: 'application/pdf', state: 'ready' },
      { id: 'notes', filename: 'Workshop notes.txt', mimeType: 'text/plain', state: 'downloaded' },
      { id: 'remote', filename: 'Not downloaded.zip', mimeType: 'application/zip', state: 'remote' },
    ],
    onPreview: () => {},
  },
};
