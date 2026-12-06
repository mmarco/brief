import type { Meta, StoryObj } from '@storybook/react-vite';
import { ExplainerModal } from './ExplainerModal';

const meta = {
  title: 'Components/Connection explainer',
  component: ExplainerModal,
  args: { connectorId: 'apple-contacts', onContinue: () => undefined, onCancel: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/ExplainerModal.tsx' },
} satisfies Meta<typeof ExplainerModal>;
export default meta;
type Story = StoryObj<typeof meta>;
export const AppleContacts: Story = {};
export const AppleNotes: Story = { args: { connectorId: 'apple-notes' } };
