import type { Meta, StoryObj } from '@storybook/react-vite';
import { DetailHeader, Parties, OpenInSource, AttachmentSummary, ImportDetails } from './DetailParts';

const meta = { title: 'Components/Readers/DetailParts', component: DetailHeader } satisfies Meta<typeof DetailHeader>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Participants = {
  render: () => (
    <Parties
      rows={[
        ['Organizer', 'Maya Chen'],
        ['Attendee', 'Alex Rivera'],
      ]}
    />
  ),
};
export const SourceLink = {
  render: () => <OpenInSource source="gmail" uri="https://mail.example/roadmap" onOpen={() => {}} />,
};
export const StoredFile = {
  render: () => <AttachmentSummary mimeType="application/pdf" bytes={65536} size={65536} state="downloaded" />,
};
export const ImportedFields = {
  render: () => <ImportDetails fields={[{ label: 'Thread ID', value: 'preview-roadmap' }]} />,
};
export const MailHeader: Story = {
  args: {
    source: 'gmail',
    title: 'Roadmap review',
    context: 'work',
    accountLabel: 'Work',
    timestamp: Date.UTC(2026, 10, 5, 14),
  },
};
