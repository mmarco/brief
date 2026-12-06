import type { Meta, StoryObj } from '@storybook/react-vite';
import { PersonRowContent } from './PersonRowContent';
import { PEOPLE } from '../../../preview/data/cast';
const meta = { title: 'Components/Contacts/PersonRowContent', component: PersonRowContent } satisfies Meta<
  typeof PersonRowContent
>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { person: PEOPLE.maya, pending: false } };
