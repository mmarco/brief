import type { Meta, StoryObj } from '@storybook/react-vite';
import { PEOPLE } from '../../../preview/data/cast';
import { contactDetail } from '../../../preview/data/details';
import { ContactAskPane } from './ContactAskPane';

const meta = {
  title: 'Components/Contact/Ask pane',
  component: ContactAskPane,
  args: { contact: contactDetail(PEOPLE.maya), held: false },
  parameters: { productionOwner: 'src/renderer/src/components/contact-ask/ContactAskPane.tsx' },
} satisfies Meta<typeof ContactAskPane>;
export default meta;
type Story = StoryObj<typeof meta>;
export const NewQuestion: Story = {};
export const ChangePending: Story = { args: { held: true } };
