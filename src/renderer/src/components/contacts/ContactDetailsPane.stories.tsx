import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactDetailsPane } from './ContactDetailsPane';
import { PEOPLE } from '../../../preview/data/cast';
import { contactDetail } from '../../../preview/data/details';
const meta = { title: 'Components/Contacts/ContactDetailsPane', component: ContactDetailsPane } satisfies Meta<
  typeof ContactDetailsPane
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    contact: contactDetail(PEOPLE.maya),
    groups: null,
    composition: null,
    compositionError: null,
    held: true,
    decisionPending: false,
    decisionError: null,
    created: false,
    hidden: false,
    attaching: false,
    onLinked: () => {},
    onChanged: () => {},
    onDone: () => {},
    onAttach: () => {},
    onAttached: () => {},
    onReset: () => {},
    onDelete: () => {},
    onHide: () => {},
    onSplit: () => {},
    onSetKind: () => {},
    onMerge: () => {},
    onUndo: () => {},
    searchContacts: async () => [PEOPLE.sam],
  },
};
