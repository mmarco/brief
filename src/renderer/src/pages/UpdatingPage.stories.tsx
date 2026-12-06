import type { Meta, StoryObj } from '@storybook/react-vite';
import { UpdatingPage } from './UpdatingPage';
const meta = { title: 'Screens/Updating', component: UpdatingPage } satisfies Meta<typeof UpdatingPage>;
export default meta;
export const Updating: StoryObj<typeof meta> = {};
