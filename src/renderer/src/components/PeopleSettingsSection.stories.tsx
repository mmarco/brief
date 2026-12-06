import type { Meta, StoryObj } from '@storybook/react-vite';
import { PeopleSettingsSection } from './PeopleSettingsSection';

const meta = {
  title: 'Components/People settings',
  component: PeopleSettingsSection,
  parameters: { productionOwner: 'src/renderer/src/components/PeopleSettingsSection.tsx' },
} satisfies Meta<typeof PeopleSettingsSection>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
