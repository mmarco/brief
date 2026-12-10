import type { Meta, StoryObj } from '@storybook/react-vite';
import { SignedInChooser } from './SignedInChooser';
import type { BrowserSignedInChoice } from '../../../../shared/web/browserSession';

const google: BrowserSignedInChoice = {
  provider: 'google',
  source: 'gmail',
  accounts: [
    { accountKey: 'alex@example.test', label: 'alex@example.test' },
    { accountKey: 'sam@example.test', label: 'sam@example.test' },
  ],
};

const meta = {
  title: 'Components/Settings/SignedInChooser',
  component: SignedInChooser,
  args: { choice: google, onConnect: () => undefined, onDismiss: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/settings/SignedInChooser.tsx' },
} satisfies Meta<typeof SignedInChooser>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A Connect found 2 signed-in Google accounts that are not connected: the user chooses. */
export const TwoGoogleAccounts: Story = {};
/** 1 account is left after the user connected the other. */
export const OneAccountLeft: Story = { args: { choice: { ...google, accounts: [google.accounts[1]!] } } };
/** A Connect runs: the buttons wait. */
export const Connecting: Story = { args: { busy: true } };
