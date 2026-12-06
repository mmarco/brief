import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';
import type { PreviewHandlers } from '../../preview/bridge';
import { ACCOUNTS, NOW } from '../../preview/data/cast';
import { RECORDS } from '../../preview/data/records';

const meta = { title: 'Screens/Content', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Browser: Story = { parameters: { briefRoute: '/content' } };

const accountHandlers = {
  readAccountContent: ({ brand, key, source, limit }) => {
    const type = brand === 'google' ? 'gmail' : 'outlook-mail';
    const account = brand === 'google' ? ACCOUNTS.gmail : ACCOUNTS.outlook;
    const records = RECORDS.filter((row) => row.accountId === account.id && row.source === type);
    return {
      state: 'available',
      accounts: [{ key, label: account.label }],
      members: [{ source: type, accountId: account.id }],
      sources: [type],
      cards: [],
      summaries: [
        {
          source: type,
          accountId: account.id,
          label: account.label,
          count: records.length,
          enabled: true,
          phase: 'idle',
          lastSuccess: NOW,
          errorCode: null,
        },
      ],
      total: records.length,
      page: { rows: source && source !== 'all' && source !== type ? [] : records.slice(0, limit), nextCursor: null },
    };
  },
} satisfies PreviewHandlers;
export const GoogleAccount: Story = {
  parameters: { briefRoute: '/content?scopeBrand=google&scopeAccount=preview-gmail', briefHandlers: accountHandlers },
};
export const MicrosoftAccount: Story = {
  parameters: {
    briefRoute: '/content?scopeBrand=microsoft&scopeAccount=preview-outlook',
    briefHandlers: accountHandlers,
  },
};
export const AppleCards: Story = { parameters: { briefRoute: '/content?tab=apple-cards' } };
export const GoogleCards: Story = { parameters: { briefRoute: '/content?tab=google-cards' } };
export const Record: Story = { parameters: { briefRoute: '/content/preview-obsidian-inbox-principles' } };
export const Knowledge: Story = { parameters: { briefRoute: '/knowledge' } };
