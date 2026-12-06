import type { Meta, StoryObj } from '@storybook/react-vite';
import { RecordRowContent, RecordRowPlace } from './RecordRow';

const meta = {
  title: 'Components/Record row',
  component: RecordRowContent,
  args: {
    source: 'gmail',
    label: 'Gmail',
    lead: 'A project update',
    excerpt: 'The revised outline is ready for review.',
    date: 'Today',
    people: 'Morgan Chen',
    where: 'Inbox',
  },
  parameters: { productionOwner: 'src/renderer/src/components/RecordRow.tsx' },
} satisfies Meta<typeof RecordRowContent>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Standard: Story = {};
export const Dense: Story = { args: { dense: true, where: null } };
export const Place: StoryObj = {
  render: () => <RecordRowPlace label="Gmail" where="Project updates" people="Maya Chen" date="Today" />,
};
