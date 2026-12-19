import type { Meta, StoryObj } from '@storybook/react-vite';
import { InspectedContentReader } from './InspectedContentReader';
import { readerExamples } from '../../../preview/data/readerExamples';
const meta = { title: 'Components/Readers/InspectedContentReader', component: InspectedContentReader } satisfies Meta<
  typeof InspectedContentReader
>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Mail: Story = {
  args: {
    inspection: {
      detail: readerExamples.gmail,
      loading: false,
      error: '',
      purged: false,
      outside: false,
      refresh: async () => {},
      attachmentAction: async () => {},
      openExternal: async () => {},
    },
  },
};
export const Loading: Story = { args: { inspection: { ...Mail.args!.inspection, detail: null, loading: true } } };
export const ReadError: Story = {
  args: { inspection: { ...Mail.args!.inspection, detail: null, error: 'The record could not be opened.' } },
};
export const FailedBody: Story = {
  args: {
    inspection: {
      ...Mail.args!.inspection,
      detail: { ...readerExamples.gmail, bodyStatus: 'failed', bodyMd: null },
    },
  },
};
