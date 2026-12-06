import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceRecordDelete, SourceRecordPurgeStatus, SourcePurgedView } from './SourceRecordDelete';

const meta = {
  title: 'Components/Delete source record',
  component: SourceRecordDelete,
  args: { recordId: 'fictional-record', title: 'Project update', onAccepted: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/SourceRecordDelete.tsx' },
} satisfies Meta<typeof SourceRecordDelete>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Trigger: Story = {};
export const CleanupRunning: StoryObj = {
  parameters: {
    briefHandlers: {
      sourceRecordPurgeProgress: () => ({
        jobId: 'preview-purge',
        source: 'whatsapp',
        status: 'running',
        errorCode: 'helper-cache-retained',
        helperCleanup: 'erasing',
      }),
    },
  },
  render: () => <SourceRecordPurgeStatus recordId="fictional-record" />,
};
export const PurgedRecord: StoryObj = {
  parameters: {
    briefHandlers: {
      sourceRecordPurgeProgress: () => ({
        jobId: 'preview-purge',
        source: 'gmail',
        status: 'complete',
        errorCode: null,
      }),
    },
  },
  render: () => (
    <SourcePurgedView recordId="fictional-record" level={1}>
      <p>The saved citation remains in the conversation where it was used.</p>
    </SourcePurgedView>
  ),
};
