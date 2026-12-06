import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceStatusBadge, SourceStatusNote } from './SourceStatus';
import { RecordRowContent } from './RecordRow';

const meta = { title: 'Components/Content/Source Status', component: SourceStatusBadge } satisfies Meta<
  typeof SourceStatusBadge
>;
export default meta;
type Story = StoryObj;

export const AccessLost: Story = {
  render: () => (
    <>
      <SourceStatusBadge status="access-lost" />
      <SourceStatusNote status="access-lost" />
    </>
  ),
};
export const DeletedAtSource: Story = {
  render: () => (
    <>
      <SourceStatusBadge status="deleted-at-source" />
      <SourceStatusNote status="deleted-at-source" />
    </>
  ),
};
export const Current: Story = {
  render: () => (
    <RecordRowContent source="gmail" label="Gmail" lead="Roadmap review" date="Today">
      <SourceStatusBadge status="current" />
    </RecordRowContent>
  ),
};
