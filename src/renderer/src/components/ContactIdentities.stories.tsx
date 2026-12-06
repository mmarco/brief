import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ContactComposition } from '../../../shared/web/contactComposition';
import { ContactIdentities } from './ContactIdentities';

const composition: ContactComposition = {
  contactId: 'fictional-alex',
  created: false,
  kind: 'person',
  identities: [
    {
      kind: 'card',
      value: 'apple-contacts:alex',
      label: 'Alex Rivera',
      displayName: 'Alex Rivera',
      entityKind: 'person',
      entityReason: 'card',
      attachedRule: 'root',
      attachedTo: null,
      sources: ['apple-contacts'],
      records: 0,
      placedByUser: false,
      origin: 'card',
      shared: null,
      seenIn: [
        {
          source: 'apple-contacts',
          accountId: 'fictional-address-book',
          account: 'Contacts',
          records: 0,
          cardRecordId: 'apple-contacts:alex',
        },
      ],
    },
  ],
  cards: [],
  decisions: [],
};
const meta = {
  title: 'Components/Contact identities',
  component: ContactIdentities,
  args: {
    composition,
    onSplit: () => undefined,
    onSetKind: () => undefined,
    onMerge: () => undefined,
    onUndo: () => undefined,
    searchContacts: async () => [],
  },
  parameters: { productionOwner: 'src/renderer/src/components/ContactIdentities.tsx' },
} satisfies Meta<typeof ContactIdentities>;
export default meta;
type Story = StoryObj<typeof meta>;
export const KnownPerson: Story = {};
export const Empty: Story = { args: { composition: { ...composition, identities: [] } } };
