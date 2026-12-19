import type { Meta, StoryObj } from '@storybook/react-vite';
import { MarkdownViewer } from './MarkdownViewer';

const meta = { title: 'Components/Content/Markdown Viewer', component: MarkdownViewer } satisfies Meta<
  typeof MarkdownViewer
>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Document: Story = {
  args: {
    text: '## Atlas review\n\nMaya proposed **three changes**:\n\n- Quieter notifications\n- Clearer groups\n- Faster access to a message',
  },
};
export const SourceLinks: Story = {
  args: { text: 'Read the [team plan](https://example.com/team-plan) and `review` the notes.' },
};

export const SlackLinks: Story = {
  args: {
    dialect: 'slack',
    text: 'Read [the agenda](https://example.com/agenda) or [the archive](http://example.com/archive).',
  },
};
