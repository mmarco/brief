import type { Meta, StoryObj } from '@storybook/react-vite';
import { waitFor } from 'storybook/test';
import { AppContent } from '../App';
import { compactSettingsHandlers, resetCompactSettingsFixture } from '../../preview/data/settings';

const meta = { title: 'Screens/Settings', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;
const compactAccountParameters = {
  briefFixture: 'compact-accounts',
  briefClock: '2026-12-09T09:42:00Z',
  briefHandlers: compactSettingsHandlers,
};
const compactAccountStory = {
  beforeEach: resetCompactSettingsFixture,
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      if (!canvasElement.querySelector('.settings-brand')) throw new Error('The source page is still loading.');
    });
    for (const button of canvasElement.querySelectorAll<HTMLButtonElement>('button[data-testid$="-180"]')) {
      button.click();
    }
    for (const select of canvasElement.querySelectorAll<HTMLSelectElement>('.settings-window select')) {
      if ([...select.options].some((option) => option.value === '180')) {
        select.value = '180';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  },
} satisfies Pick<Story, 'beforeEach' | 'play'>;

export const General: Story = { parameters: { briefRoute: '/settings/general' } };
export const People: Story = { parameters: { briefRoute: '/settings/people' } };
export const SearchAndAssistant: Story = { parameters: { briefRoute: '/settings/search-and-assistant' } };
export const Apple: Story = {
  ...compactAccountStory,
  parameters: { ...compactAccountParameters, briefRoute: '/settings/apple' },
};
export const Google: Story = {
  ...compactAccountStory,
  parameters: { ...compactAccountParameters, briefRoute: '/settings/google' },
};
export const Microsoft: Story = {
  ...compactAccountStory,
  parameters: { ...compactAccountParameters, briefRoute: '/settings/microsoft' },
};
export const Slack: Story = {
  ...compactAccountStory,
  parameters: { ...compactAccountParameters, briefRoute: '/settings/slack' },
};
export const Obsidian: Story = {
  ...compactAccountStory,
  parameters: { ...compactAccountParameters, briefRoute: '/settings/obsidian' },
};
export const Whatsapp: Story = {
  ...compactAccountStory,
  parameters: { ...compactAccountParameters, briefRoute: '/settings/whatsapp' },
};
export const Assistant: Story = { parameters: { briefRoute: '/settings/search-and-assistant?tab=ai-provider' } };
