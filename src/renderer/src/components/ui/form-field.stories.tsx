import type { Meta, StoryObj } from '@storybook/react-vite';
import { FormField } from './form-field';

const meta = {
  title: 'Shared controls/Form field',
  component: FormField,
  parameters: { productionOwner: 'src/renderer/src/components/ui/form-field.tsx' },
} satisfies Meta<typeof FormField>;
export default meta;
type Story = StoryObj<typeof meta>;
export const WithDescription: Story = {
  args: {
    controlId: 'story-name',
    label: 'Display name',
    description: 'This name appears on your profile.',
    children: (attributes) => <input {...attributes} defaultValue="Alex Rivera" />,
  },
};
export const ValidationError: Story = {
  args: {
    controlId: 'story-email',
    label: 'Email address',
    required: true,
    error: 'Enter a valid email address.',
    children: (attributes) => <input {...attributes} defaultValue="invalid" />,
  },
};
