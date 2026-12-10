import type { Meta, StoryObj } from '@storybook/react-vite';
import { SettingsList } from './SettingsList';
import { brandViews } from '../../lib/settingsBrands';
const meta = { title: 'Components/Settings/SettingsList', component: SettingsList } satisfies Meta<typeof SettingsList>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { current: 'general', brands: brandViews([]) } };
export const RepairSignIns: StoryObj<typeof meta> = {
  args: {
    current: 'general',
    brands: brandViews([]),
    repair: {
      candidates: [
        {
          account: { provider: 'google', accountKey: 'ada@example.com' },
          label: 'ada@example.com',
          state: 'sign-in-needed',
        },
        { account: { provider: 'slack', accountKey: 'slack:T0001:U0001' }, label: 'Northwind', state: 'sign-in-again' },
      ],
      progress: null,
      onStart: () => undefined,
    },
  },
};

const multiple = brandViews([
  {
    id: 'outlook-mail',
    status: 'connected',
    accounts: [
      { id: 'one', key: 'one@example.com', label: 'One', count: 18, state: 'connected' },
      { id: 'two', key: 'two@example.com', label: 'Two', count: 4, state: 'sign-in-needed' },
    ],
  },
]);

export const MultipleAccounts: StoryObj<typeof meta> = {
  args: { current: 'microsoft', brands: multiple },
};

export const CollapsedAccounts: StoryObj<typeof meta> = {
  args: { current: 'microsoft', brands: multiple },
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="settings-list-accounts-microsoft-toggle"]')?.click();
  },
};
