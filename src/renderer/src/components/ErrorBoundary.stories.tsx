import type { Meta, StoryObj } from '@storybook/react-vite';
import { ErrorBoundary } from './ErrorBoundary';

function BrokenExample(): JSX.Element {
  throw new Error('Fictional render failure');
}
const meta = {
  title: 'Components/Error boundary',
  parameters: { productionOwner: 'src/renderer/src/components/ErrorBoundary.tsx' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Fallback: Story = {
  render: () => (
    <ErrorBoundary reload={() => undefined}>
      <BrokenExample />
    </ErrorBoundary>
  ),
};
