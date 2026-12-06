import type { Meta, StoryObj } from '@storybook/react-vite';
import { SettingsList } from './SettingsList';
import { brandViews } from '../../lib/settingsBrands';
const meta = { title: 'Components/Settings/SettingsList', component: SettingsList } satisfies Meta<typeof SettingsList>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { current: 'general', brands: brandViews([]) } };
