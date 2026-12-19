import type { Meta, StoryObj } from '@storybook/react-vite';
import { DmHeading } from './DmHeading';

const meta = { title: 'Components/Chat/DmHeading', component: DmHeading } satisfies Meta<typeof DmHeading>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Group: Story = {
  args: {
    title: 'Ashley, Bharath, Casey',
    participants: [
      { identity: 'slack:team:ashley', text: 'Ashley', contact: { id: 'ashley', name: 'Ashley', verified: true } },
      { identity: 'slack:team:bharath', text: 'Bharath', contact: { id: 'bharath', name: 'Bharath', verified: true } },
      { identity: 'slack:team:casey', text: 'Casey' },
    ],
  },
};

export const CustomTitle: Story = { args: { title: 'Project planning' } };

/** A direct conversation whose person no Contact holds: the name opens the no-Contact card (messaging-polish D1). */
export const DirectNoContact: Story = {
  args: {
    title: 'Lena',
    participants: [{ identity: '+15550142290', text: 'Lena', contact: null }],
    partner: {
      contact: null,
      unresolved: { identifier: '+15550142290', suggestedName: 'Lena', source: 'whatsapp', conversationLabel: null },
    },
  },
};
