import type { Meta, StoryObj } from '@storybook/react-vite';
import { AutomaticDownloads } from './AutomaticDownloads';

const meta = { title: 'Components/Settings/AutomaticDownloads', component: AutomaticDownloads } satisfies Meta<
  typeof AutomaticDownloads
>;
export default meta;
export const Defaults: StoryObj<typeof meta> = { args: { overrides: {}, onSave: async (next) => next } };
export const Mixed: StoryObj<typeof meta> = {
  args: { overrides: { 'apple-mail': 10, slack: 50, whatsapp: 'manual' }, onSave: async (next) => next },
};
