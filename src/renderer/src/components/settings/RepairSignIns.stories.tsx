import type { Meta, StoryObj } from '@storybook/react-vite';
import { RepairSignIns } from './RepairSignIns';
import type {
  BrowserProvider,
  BrowserRepairCandidate,
  BrowserSignInProgress,
  BrowserSignInResultEntry,
} from '../../../../shared/web/browserSession';

const ada: BrowserRepairCandidate = {
  account: { provider: 'google', accountKey: 'ada@example.com' },
  label: 'ada@example.com',
  state: 'sign-in-needed',
};
const carol: BrowserRepairCandidate = {
  account: { provider: 'google', accountKey: 'carol@example.com' },
  label: 'carol@example.com',
  state: 'sign-in-needed',
};
const team: BrowserRepairCandidate = {
  account: { provider: 'slack', accountKey: 'slack:T0001:U0001' },
  label: 'Northwind',
  state: 'sign-in-again',
};

const meta = {
  title: 'Components/Settings/RepairSignIns',
  component: RepairSignIns,
  args: { candidates: [ada, carol, team], progress: null, onStart: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/settings/RepairSignIns.tsx' },
} satisfies Meta<typeof RepairSignIns>;
export default meta;
type Story = StoryObj<typeof meta>;

/** No account needs sign-in: Repair sign-ins shows nothing in its place. */
export const NoCandidates: Story = {
  args: { candidates: [] },
  render: (args) => (
    <div className="settings-notes" data-testid="repair-sign-ins-slot">
      <RepairSignIns {...args} />
    </div>
  ),
};
export const OneAccount: Story = { args: { candidates: [ada] } };
export const ThreeAccountsOfTwoProviders: Story = {};

/** The sign-in progress that main reports to 1 provider of the session. */
const repair = (
  provider: BrowserProvider,
  phase: BrowserSignInProgress['phase'],
  results: BrowserSignInResultEntry[] | null = null,
): BrowserSignInProgress => ({ provider, source: provider, mode: 'repair', accountKey: null, phase, results });

/** Chrome opens: imports pause. The phase shows once for the 2 providers. */
export const Opening: Story = {
  args: { running: true, signIns: [repair('google', 'opening'), repair('slack', 'opening')] },
};
/** The window is open. The user signs in and closes it; Brief checks the sign-ins only after the close. */
export const InProgress: Story = {
  args: { running: true, signIns: [repair('google', 'open'), repair('slack', 'open')] },
};
/** The window closed: Brief checks which accounts are signed in. */
export const Checking: Story = {
  args: { running: true, signIns: [repair('google', 'checking'), repair('slack', 'checking')] },
};
/** 1 outcome line for each account: 1 connected, 1 wrong account, 1 with nobody signed in. */
export const ClosedWithWrongAccount: Story = {
  args: {
    candidates: [carol, team],
    progress: [],
    signIns: [
      repair('google', 'done', [
        { accountKey: ada.account.accountKey, label: ada.label, outcome: 'connected' },
        { accountKey: carol.account.accountKey, label: carol.label, outcome: 'wrong-account' },
      ]),
      repair('slack', 'done', [
        { accountKey: team.account.accountKey, label: team.label, outcome: 'nobody-signed-in' },
      ]),
    ],
  },
};
export const ClosedWithOneStillNeeded: Story = {
  args: {
    candidates: [team],
    progress: [],
    signIns: [
      repair('google', 'done', [
        { accountKey: ada.account.accountKey, label: ada.label, outcome: 'connected' },
        { accountKey: carol.account.accountKey, label: carol.label, outcome: 'connected' },
      ]),
      repair('slack', 'done', [
        { accountKey: team.account.accountKey, label: team.label, outcome: 'nobody-signed-in' },
      ]),
    ],
  },
};
/** Chrome is not installed: each account states it. */
export const ChromeNecessary: Story = {
  args: {
    candidates: [ada],
    signIns: [
      repair('google', 'done', [{ accountKey: ada.account.accountKey, label: null, outcome: 'browser-missing' }]),
    ],
  },
};

/** The narrow Settings index must leave space on each side of the repair controls. */
export const CompactIndex: Story = {
  render: (args) => (
    <nav className="settings-list" style={{ width: 224 }}>
      <p className="settings-list__group">Accounts &amp; sources</p>
      <RepairSignIns {...args} />
    </nav>
  ),
  play: async ({ canvasElement }) => {
    const panel = canvasElement.querySelector('nav')!;
    const action = canvasElement.querySelector('button')!;
    const bounds = action.getBoundingClientRect();
    const index = panel.getBoundingClientRect();
    if (bounds.left <= index.left || bounds.right >= index.right || panel.scrollWidth > panel.clientWidth) {
      throw new Error('The repair action must fit inside the Settings index with space on both sides.');
    }
  },
};
