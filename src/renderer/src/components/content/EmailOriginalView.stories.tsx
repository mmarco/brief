import type { Meta, StoryObj } from '@storybook/react-vite';
import { EmailOriginalView } from './EmailOriginalView';

const meta = {
  title: 'Components/Content/Original email view',
  component: EmailOriginalView,
  args: { recordId: 'fictional-email', fallback: <p>The message body is available in the standard reading view.</p> },
  parameters: {
    productionOwner: 'src/renderer/src/components/content/EmailOriginalView.tsx',
    briefHandlers: { emailOriginal: () => null },
  },
} satisfies Meta<typeof EmailOriginalView>;
export default meta;
type Story = StoryObj<typeof meta>;
export const MarkdownFallback: Story = {};
export const PartialBodyNotice: Story = { args: { notice: <p>Only part of this message is available.</p> } };
