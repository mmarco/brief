import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConnectBlock, type ConnectBlockProps } from './ConnectBlock';
import {
  BROWSER_SIGN_IN_OUTCOMES,
  type BrowserProvider,
  type BrowserSignInOutcome,
  type BrowserSignInPhase,
  type BrowserSignInProgress,
} from '../../../../shared/web/browserSession';

const SOURCE: Record<BrowserProvider, string> = {
  google: 'gmail',
  microsoft: 'outlook-mail',
  slack: 'slack',
  whatsapp: 'whatsapp',
  apple: 'apple-mail',
};

/** A fictional account of each provider, for the results that name one. */
const ACCOUNT: Record<BrowserProvider, string> = {
  google: 'alex@example.test',
  microsoft: 'alex@contoso.example',
  slack: 'Northwind',
  whatsapp: '+1 555 0100',
  apple: 'alex@icloud.example',
};

/** A second fictional account, for the list to choose from. */
const OTHER: Record<BrowserProvider, string> = {
  google: 'sam@example.test',
  microsoft: 'sam@contoso.example',
  slack: 'Contoso',
  whatsapp: '+1 555 0101',
  apple: 'sam@icloud.example',
};

/** The providers whose sources take a first import window. */
const WINDOW: ReadonlySet<BrowserProvider> = new Set(['google', 'microsoft', 'slack', 'whatsapp']);

const phase = (provider: BrowserProvider, at: Exclude<BrowserSignInPhase, 'done'>): BrowserSignInProgress => ({
  provider,
  source: SOURCE[provider],
  mode: 'connect',
  accountKey: null,
  phase: at,
  results: null,
});

const result = (provider: BrowserProvider, outcome: BrowserSignInOutcome): BrowserSignInProgress => ({
  ...phase(provider, 'opening'),
  phase: 'done',
  results: [
    {
      accountKey: null,
      label:
        outcome === 'connected' || outcome === 'limit' || outcome === 'already-connected' ? ACCOUNT[provider] : null,
      outcome,
    },
  ],
});

const noop = () => undefined;

/** The props of a block in a story: the list to choose from after `several-signed-in`. */
const props = (provider: BrowserProvider, progress: BrowserSignInProgress | null): ConnectBlockProps => ({
  provider,
  progress,
  onConnect: noop,
  onCancel: noop,
  onTryAgain: noop,
  chooser: {
    choice: {
      provider,
      source: SOURCE[provider],
      accounts: [
        { accountKey: `${provider}-1`, label: ACCOUNT[provider] },
        { accountKey: `${provider}-2`, label: OTHER[provider] },
      ],
    },
    onConnect: noop,
    onDismiss: noop,
  },
});

/** The import window row keeps its own choice in a story. */
function WithWindow(block: ConnectBlockProps): JSX.Element {
  const [days, setDays] = useState(365);
  return (
    <ConnectBlock {...block} importWindow={WINDOW.has(block.provider) ? { value: days, onChange: setDays } : null} />
  );
}

/** Each phase, then each result, of 1 provider, in the order a sign-in reaches them. */
function AllStates({ provider }: { provider: BrowserProvider }): JSX.Element {
  const states: Array<[string, BrowserSignInProgress | null]> = [
    ['idle', null],
    ['opening', phase(provider, 'opening')],
    ['open', phase(provider, 'open')],
    ['checking', phase(provider, 'checking')],
    ...BROWSER_SIGN_IN_OUTCOMES.map((outcome): [string, BrowserSignInProgress] => [outcome, result(provider, outcome)]),
  ];
  return (
    <div style={{ display: 'grid', gap: 32, maxWidth: 720 }}>
      {states.map(([key, progress]) => (
        <WithWindow key={key} {...props(provider, progress)} />
      ))}
    </div>
  );
}

const meta = {
  title: 'Components/Settings/ConnectBlock',
  component: ConnectBlock,
  args: props('microsoft', null),
  render: (args) => <WithWindow {...args} />,
  parameters: { productionOwner: 'src/renderer/src/components/settings/ConnectBlock.tsx' },
} satisfies Meta<typeof ConnectBlock>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Before connecting: "Not connected", Connect, and 4 steps not started. */
export const MicrosoftNotConnected: Story = {};
/** The compact source-page block uses the 19px account heading and close spacing. */
export const GoogleCompact: Story = { args: { ...props('google', null), compact: true } };
/** A second Microsoft sign-in starts from an explicit additional-account prompt. */
export const MicrosoftAnotherAccount: Story = { args: { additionalAccount: true } };
/** Chrome opens: step 1 is current, and Cancel ends the sign-in. */
export const MicrosoftLaunching: Story = { args: { progress: phase('microsoft', 'opening') } };
/** Chrome is open: the user signs in, then closes the window. */
export const MicrosoftOpen: Story = { args: { progress: phase('microsoft', 'open') } };
/** The window closed: Brief checks which account is signed in. No action. */
export const MicrosoftChecking: Story = { args: { progress: phase('microsoft', 'checking') } };
/** Nobody signed in: the reason, "You sign in" failed, and Try again. */
export const MicrosoftNobodySignedIn: Story = { args: { progress: result('microsoft', 'nobody-signed-in') } };
/** Several signed-in accounts and none new: the list to choose from. */
export const GoogleSeveralSignedIn: Story = { args: props('google', result('google', 'several-signed-in')) };
/** The Apple Account limit before a sign-in: the connected account, and no Connect. */
export const AppleLimitReached: Story = {
  args: { ...props('apple', null), limitReached: { label: ACCOUNT.apple } },
};

/** Each phase and each result for Google, with the Drive disclosure. */
export const GoogleAllStates: Story = { render: () => <AllStates provider="google" /> };
/** Each phase and each result for Microsoft. */
export const MicrosoftAllStates: Story = { render: () => <AllStates provider="microsoft" /> };
/** Each phase and each result for Slack. */
export const SlackAllStates: Story = { render: () => <AllStates provider="slack" /> };
/** Each phase and each result for WhatsApp, which links a number. */
export const WhatsAppAllStates: Story = { render: () => <AllStates provider="whatsapp" /> };
/** Each phase and each result for Apple. */
export const AppleAllStates: Story = { render: () => <AllStates provider="apple" /> };
