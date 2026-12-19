import type { Meta, StoryObj } from '@storybook/react-vite';
import { SettingsList } from './SettingsList';
import { brandViews } from '../../lib/settingsBrands';
const meta = { title: 'Components/Settings/SettingsList', component: SettingsList } satisfies Meta<typeof SettingsList>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { current: 'general', brands: brandViews([]) } };
export const AccountsNeedingSignIn: StoryObj<typeof meta> = {
  args: {
    current: 'google',
    brands: brandViews([
      {
        id: 'gmail',
        status: 'connected',
        accounts: [{ id: 'ada', key: 'ada@example.com', label: 'ada@example.com', count: 8, state: 'sign-in-needed' }],
      },
      {
        id: 'slack',
        status: 'connected',
        accounts: [
          { id: 'workspace', key: 'slack:T0001:U0001', label: 'Northwind', count: 42, state: 'sign-in-again' },
        ],
      },
    ]),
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
  name: 'Multiple accounts in one row',
  args: { current: 'microsoft', brands: multiple },
};

export const KeptAccount: StoryObj<typeof meta> = {
  args: {
    current: 'google',
    brands: brandViews([
      {
        id: 'gmail',
        status: 'connected',
        accounts: [
          { id: 'active', key: 'ada@example.com', label: 'ada@example.com', count: 18, state: 'connected' },
          {
            id: 'kept',
            key: 'grace@example.com',
            label: 'grace@example.com',
            count: 4,
            state: 'disconnected-retained',
          },
        ],
      },
    ]),
  },
};

export const StatusUnavailable: StoryObj<typeof meta> = {
  args: { current: 'general', brands: multiple, availability: 'unavailable' },
};

export const WindowsBrands: StoryObj<typeof meta> = {
  args: { current: 'general', brands: brandViews([], 'win32') },
};
