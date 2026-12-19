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
export const Trigger: Story = {
  parameters: {
    briefHandlers: {
      sourceRecordDeletePreview: () => ({
        source: 'gmail',
        accountLabel: 'alex@example.test',
        recordId: 'fictional-record',
        token: 'preview',
        versionCount: 2,
        evidenceCount: 1,
        ownedFileCount: 0,
      }),
    },
  },
};
export const CleanupRunning: StoryObj = {
  parameters: {
    briefHandlers: {
      sourceRecordPurgeProgress: () => ({
        jobId: 'preview-purge',
        source: 'whatsapp',
        status: 'running',
        errorCode: 'file-cleanup-pending',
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
