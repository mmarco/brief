import type { Meta, StoryObj } from '@storybook/react-vite';
import { BrowserUpgradeNotice } from './BrowserUpgradeNotice';
import type { BrowserRepairCandidate } from '../../../../shared/web/browserSession';

const again = (provider: BrowserRepairCandidate['account']['provider'], key: string, label = key) =>
  ({ account: { provider, accountKey: key }, label, state: 'sign-in-again' }) as const satisfies BrowserRepairCandidate;
const upgraded = [
  again('google', 'ada@example.com'),
  again('microsoft', 'tenant:ada@contoso.com', 'ada@contoso.com'),
  again('whatsapp', 'whatsapp:+15550001', '+1 555 0001'),
  again('whatsapp', 'whatsapp:+15550002', '+1 555 0002'),
  again('slack', 'slack:T0001:U0001', 'Northwind'),
];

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
/** After the upgrade every moved account signs in again: Repair sign-ins offers all of them in 1 session. */
export const SignInAgain: Story = {
  args: {
    notice: { appleSources: [], signInAgain: 5 },
    repair: { candidates: upgraded, progress: null, onStart: () => undefined },
  },
};
export const AppleAndSignInAgain: Story = {
  args: {
    notice: { appleSources: ['apple-mail'], signInAgain: 5 },
    repair: { candidates: upgraded, progress: null, onStart: () => undefined },
  },
};
