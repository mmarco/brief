import type { Meta, StoryObj } from '@storybook/react-vite';
import { BrowserUpgradeNotice } from './BrowserUpgradeNotice';

const meta = {
  title: 'Components/Settings/BrowserUpgradeNotice',
  component: BrowserUpgradeNotice,
  args: { notice: { appleSources: ['apple-mail', 'apple-notes'], signInAgain: 0 }, onDismiss: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/settings/BrowserUpgradeNotice.tsx' },
} satisfies Meta<typeof BrowserUpgradeNotice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AppleMailAndNotes: Story = {};
export const EveryAppleSource: Story = {
  args: { notice: { appleSources: ['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'], signInAgain: 0 } },
};
export const OneAppleSource: Story = { args: { notice: { appleSources: ['apple-calendar'], signInAgain: 0 } } };
export const SignInAgain: Story = {
  args: {
    notice: { appleSources: [], signInAgain: 5 },
  },
};
export const AppleAndSignInAgain: Story = {
  args: {
    notice: { appleSources: ['apple-mail'], signInAgain: 5 },
  },
};
