/**
 * Renderer-safe names of the browser session (add-browser-session-sources D16): the providers, the account
 * key, the account states, the stated read and presence effect, and the repair progress.
 */

/** The providers whose sources use the one Brief-owned browser profile. */
export type BrowserProvider = 'google' | 'microsoft' | 'slack' | 'whatsapp' | 'apple';

export const BROWSER_PROVIDERS: readonly BrowserProvider[] = ['google', 'microsoft', 'slack', 'whatsapp', 'apple'];

/** One signed-in account in the browser profile. `accountKey` is the provider's account identity. */
export interface BrowserAccountKey {
  provider: BrowserProvider;
  accountKey: string;
}

/**
 * The browser state of an account (D7). `sign-in-needed`: the provider ended the session. `needs-update`: the
 * web app changed. `sign-in-again`: an account connected before this capability, after the upgrade (D9).
 */
export type BrowserAccountState = 'connected' | 'sign-in-needed' | 'needs-update' | 'sign-in-again';

/**
 * The state of an account after Check again (D7): `connected` when its page parses again, `sign-in-needed` when the
 * page shows the provider's signed-out state, else `needs-update`.
 */
export type BrowserCheckOutcome = 'connected' | 'sign-in-needed' | 'needs-update';

/** The action on the row of an account that shows "Brief needs an update" (D7). */
export const BROWSER_CHECK_AGAIN_LABEL = 'Check again';

/** What Settings shows for each browser state that needs the user (spec browser-session-sources). */
export const BROWSER_ACCOUNT_STATE_LABELS: Readonly<Record<Exclude<BrowserAccountState, 'connected'>, string>> = {
  'sign-in-needed': 'Sign-in needed',
  'needs-update': 'Brief needs an update',
  'sign-in-again': 'Sign in again',
};

/**
 * The stated effect of an import on read state and presence (D5a), shown where the user connects the source.
 * Conservative until the proving tasks record the measured effect.
 */
export const BROWSER_SESSION_EFFECT_TEXT: Record<'slack' | 'whatsapp', string> = {
  slack: 'An import can mark Slack messages as read and show you as online.',
  whatsapp: 'An import can mark WhatsApp messages as read and show you as online.',
};

/** The progress of one account in a repair session (D17). */
export type BrowserRepairAccountState = 'still-needed' | 'repaired' | 'wrong-account';

/** One account that Repair sign-ins offers (D17). */
export interface BrowserRepairCandidate {
  account: BrowserAccountKey;
  label: string;
  state: 'sign-in-needed' | 'sign-in-again';
}

/**
 * The progress of each account in a repair session. `limit`: the account of a provider with a limit of 1 that another
 * held account took in the one tab of that provider (D2); it stays still needed.
 */
export type BrowserRepairProgress = ReadonlyArray<{
  account: BrowserAccountKey;
  state: BrowserRepairAccountState;
  limit?: { connectedLabel: string };
}>;

/** How a repair session ended. Closing the window is never an error (D17). */
export type BrowserRepairResult =
  { kind: 'closed'; progress: BrowserRepairProgress } | { kind: 'busy' } | { kind: 'unavailable'; reason: string };

/** The provider whose browser session each moved source uses (D2, D12, D13). */
export const BROWSER_SOURCE_PROVIDER: Readonly<Record<string, BrowserProvider>> = {
  gmail: 'google',
  'google-calendar': 'google',
  'google-contacts': 'google',
  'google-drive': 'google',
  'outlook-mail': 'microsoft',
  slack: 'slack',
  whatsapp: 'whatsapp',
  'apple-mail': 'apple',
  'apple-contacts': 'apple',
  'apple-calendar': 'apple',
  'apple-notes': 'apple',
};

/** True for a source that reads and writes in the Brief-owned browser session; iMessage and Obsidian do not. */
export function isBrowserSource(source: string): boolean {
  return Object.hasOwn(BROWSER_SOURCE_PROVIDER, source);
}

/** The Apple sources whose earlier local data the upgrade removes (D9 step 5), in Settings order. */
export const BROWSER_APPLE_SOURCES = ['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'] as const;
export type BrowserAppleSource = (typeof BROWSER_APPLE_SOURCES)[number];

/**
 * The upgrade notice of Settings (D9). `appleSources`: the Apple sources whose earlier local records and accounts
 * Brief removes after the notice shows, or empty when nothing is removed. `signInAgain`: how many accounts connected
 * before the browser session sign in again, which Repair sign-ins does in 1 session (D17).
 */
export interface BrowserUpgradeNotice {
  appleSources: readonly BrowserAppleSource[];
  signInAgain: number;
}

const APPLE_SOURCE_NAMES: Readonly<Record<BrowserAppleSource, string>> = {
  'apple-mail': 'Apple Mail',
  'apple-contacts': 'Apple Contacts',
  'apple-calendar': 'Apple Calendar',
  'apple-notes': 'Apple Notes',
};

/** What the upgrade notice says about the earlier local Apple data (spec "Earlier local Apple data is removed at the upgrade"). */
export function appleUpgradeNoticeLines(sources: readonly BrowserAppleSource[]): string[] {
  if (sources.length === 0) return [];
  const names = sources.map((source) => APPLE_SOURCE_NAMES[source]);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
  return [
    `Brief removes the records and accounts of ${list} that it read on this Mac. After you sign in to your Apple Account, Brief imports them from iCloud.`,
    'Mail accounts of the Mail app that are not iCloud no longer appear in Brief.',
    'The apps on your Mac do not change.',
  ];
}

export const BROWSER_PROVIDER_NAMES: Readonly<Record<BrowserProvider, string>> = {
  google: 'Google',
  microsoft: 'Microsoft',
  slack: 'Slack',
  whatsapp: 'WhatsApp',
  apple: 'Apple',
};

/** The Drive disclosure before a Google sign-in (D13, google-drive-files). */
export const BROWSER_DRIVE_DISCLOSURE =
  'Signing in also connects Google Drive. Brief stores file names and details, Search sends the words you type to Google, and Ask reads and keeps a file’s text only when you ask about that file.';

/**
 * What the user does in the visible window (D3). Brief cannot see inside the window, so the window does not close by
 * itself: Brief checks the sign-in after the user closed it.
 */
export const BROWSER_SIGN_IN_CLOSE_STEP = 'Sign in, then close the browser window.';

/** The facts Brief states before the sign-in window opens (spec "The user signs in manually in a visible window"). */
export function browserSignInFacts(provider: BrowserProvider): string[] {
  const name = BROWSER_PROVIDER_NAMES[provider];
  const facts = [
    `You sign in yourself in a Chrome window. ${name} can send you a new sign-in alert.`,
    BROWSER_SIGN_IN_CLOSE_STEP,
    `Automated access can conflict with ${name}’s terms.`,
  ];
  if (provider === 'microsoft' || provider === 'apple')
    facts.push(
      'Your passkey can be on your phone or in iCloud Keychain. Select “Keep me signed in” and “Trust this browser”.',
    );
  return facts;
}

/** The limits Brief states where the user connects a source (spec "Limits of a source are stated where the user connects it"). */
export const BROWSER_SOURCE_LIMITS: Readonly<Record<BrowserProvider, readonly string[]>> = {
  google: ['Several Google accounts use Google’s own multi-account sign-in.', 'Disconnect ends nothing at Google.'],
  microsoft: [
    'Several Microsoft accounts use Microsoft’s own account switching.',
    'Disconnect ends nothing at Microsoft.',
  ],
  slack: ['Disconnect ends nothing at Slack.'],
  whatsapp: [
    'Older history can be unavailable: Brief reads what WhatsApp Web makes available.',
    'Brief can connect only 1 WhatsApp number.',
    'Disconnect ends nothing at WhatsApp.',
  ],
  apple: [
    'Brief reads iCloud data only. Mail accounts of the Mail app that are not iCloud do not appear.',
    'Brief can connect only 1 Apple Account.',
    'Disconnect ends nothing at Apple.',
  ],
};

/**
 * What Disconnect says for a browser-session account (D11): Brief ends nothing at the provider, and where the user
 * removes Brief's session or linked device there.
 */
export const BROWSER_DISCONNECT_NOTE: Readonly<Record<BrowserProvider, { text: string; link: string; url: string }>> = {
  google: {
    text: 'Brief does not sign you out of Google. Google can still list Brief’s Chrome session.',
    link: 'Open Google’s device list',
    url: 'https://myaccount.google.com/device-activity',
  },
  microsoft: {
    text: 'Brief does not sign you out of Microsoft. Microsoft can still list Brief’s Chrome session.',
    link: 'Open Microsoft’s sign-in list',
    url: 'https://mysignins.microsoft.com/',
  },
  slack: {
    text: 'Brief does not sign you out of Slack. Slack can still list Brief’s Chrome session.',
    link: 'Open Slack’s account settings',
    url: 'https://slack.com/account/settings',
  },
  whatsapp: {
    text: 'Brief does not unlink itself. Your phone can still list Brief as a linked device: remove it in WhatsApp under Linked devices.',
    link: 'Open WhatsApp Help',
    url: 'https://faq.whatsapp.com/',
  },
  apple: {
    text: 'Brief does not sign you out of iCloud. Apple can still list Brief’s Chrome session.',
    link: 'Open your Apple Account',
    url: 'https://account.apple.com/',
  },
};

/** The signed-in sessions of a provider that a Connect found and did not bind, for the user to choose (D3). */
export interface BrowserSignedInChoice {
  provider: BrowserProvider;
  /** The source whose Connect binds a chosen session: `gmail`, `outlook-mail`, `slack`, `whatsapp` or `apple-mail`. */
  source: string;
  accounts: ReadonlyArray<{ accountKey: string; label: string }>;
}

/** The one line above the list of signed-in sessions in Settings. */
export const BROWSER_SIGNED_IN_CHOICE_LINE =
  'These accounts are signed in in Brief’s browser. Choose the accounts to connect.';

/**
 * The phase of a browser sign-in (clarify-source-connection-settings D1). `opening`: Brief waits for running imports to
 * pause and starts the browser. `open`: the window is on screen. `checking`: the window closed, and Brief reads which
 * account is signed in. `done`: the result is known.
 */
export type BrowserSignInPhase = 'opening' | 'open' | 'checking' | 'done';

/** The result of a sign-in, built from the sign-in result and how the window ended (D2). A closed list. */
export const BROWSER_SIGN_IN_OUTCOMES = [
  'connected',
  'already-connected',
  'nobody-signed-in',
  'wrong-account',
  'limit',
  'several-signed-in',
  'browser-missing',
  'busy',
  'cancelled',
  'timeout',
  'failed',
] as const;
export type BrowserSignInOutcome = (typeof BROWSER_SIGN_IN_OUTCOMES)[number];

/**
 * The result of a sign-in for 1 account. `label`: the label of the account that connected or that the result names;
 * for `limit`, the label of the connected account that holds the limit.
 */
export interface BrowserSignInResultEntry {
  accountKey: string | null;
  label: string | null;
  outcome: BrowserSignInOutcome;
}

/** The progress of the sign-in of 1 provider, which main keeps in memory and sends to the windows (D1). */
export interface BrowserSignInProgress {
  provider: BrowserProvider;
  /** Main's cancellation key for this visible session. All entries of one repair share it. */
  attemptId?: number;
  /** Correlates a phase with the renderer request that started it, including before an attempt ID arrives. */
  requestId?: string;
  /** Number of requested accounts, when this progress describes a repair. */
  repairAccountCount?: number;
  /** The source whose Connect started it. */
  source: string;
  mode: 'connect' | 'reconnect' | 'choose' | 'repair';
  accountKey: string | null;
  phase: BrowserSignInPhase;
  /** Set with `done`. 1 entry for a Connect; 1 entry for each account of a repair session. */
  results: BrowserSignInResultEntry[] | null;
}

/** What 1 account of each provider is called in a result text. WhatsApp links a number. */
const SIGN_IN_ACCOUNT_NOUN: Readonly<Record<BrowserProvider, { one: string; several: string }>> = {
  google: { one: 'Google account', several: 'Google accounts' },
  microsoft: { one: 'Microsoft account', several: 'Microsoft accounts' },
  slack: { one: 'Slack workspace', several: 'Slack workspaces' },
  whatsapp: { one: 'number', several: 'numbers' },
  apple: { one: 'Apple Account', several: 'Apple Accounts' },
};

/**
 * The text of a sign-in result (D2), in plain sentences with no code. WhatsApp says "linked" where the others say
 * "connected". `label`: the account that connected, or for `limit` the connected account that holds the limit.
 */
export function browserSignInOutcomeText(
  outcome: BrowserSignInOutcome,
  provider: BrowserProvider,
  o: { label?: string } = {},
): string {
  const linked = provider === 'whatsapp';
  const done = linked ? 'linked' : 'connected';
  const signedIn = linked ? 'linked' : 'signed in';
  const not = linked ? 'Not linked.' : 'Not connected.';
  const noun = SIGN_IN_ACCOUNT_NOUN[provider];
  const label = o.label?.trim() || null;
  switch (outcome) {
    case 'connected':
      return label ? `${label} is ${done}.` : linked ? 'Linked.' : 'Connected.';
    case 'already-connected':
      return `${not} ${label ?? `This ${noun.one}`} is ${done} already.`;
    case 'nobody-signed-in':
      return `${not} No ${noun.one} was ${signedIn} when the window closed.`;
    case 'wrong-account':
      return `${not} Another ${noun.one} was ${signedIn}, not the one that you selected.`;
    case 'limit':
      return label
        ? `${not} ${label} is ${done}, and Brief can ${linked ? 'link' : 'connect'} no other ${noun.one}.`
        : `${not} Brief can ${linked ? 'link' : 'connect'} no other ${noun.one}.`;
    case 'several-signed-in':
      return `${not} Several ${noun.several} are ${signedIn} in Brief’s browser. Choose the ${noun.several} to ${linked ? 'link' : 'connect'}.`;
    case 'browser-missing':
      return `${not} Google Chrome is necessary to ${linked ? 'link' : 'connect'} ${BROWSER_PROVIDER_NAMES[provider]}.`;
    case 'busy':
      return `${not} Another sign-in window is open. Close it, then try again.`;
    case 'cancelled':
      return `${not} You cancelled.`;
    case 'timeout':
      return `${not} The window stayed open too long, and Brief closed it.`;
    case 'failed':
      return `${not} Brief could not complete the ${linked ? 'link' : 'sign-in'}.`;
  }
}

/**
 * The texts of the connect block (clarify-source-connection-settings D3, docs/DESIGN.md "Connect block"). The block
 * holds no text of its own: Settings, Setup and Repair sign-ins read these.
 */
export const BROWSER_CONNECT_TITLES: Readonly<Record<BrowserProvider, string>> = {
  google: 'Connect a Google account',
  microsoft: 'Connect a Microsoft account',
  slack: 'Connect a Slack workspace',
  whatsapp: 'Link a WhatsApp number',
  apple: 'Connect your Apple Account',
};

/** The state of the connect block before a result: `idle` is before a sign-in starts. */
export type BrowserConnectPhase = 'idle' | Exclude<BrowserSignInPhase, 'done'>;

const CONNECT_IDLE_LINE: Readonly<Record<BrowserProvider, string>> = {
  google: 'Not connected. Connects Gmail, Calendar, Contacts and Drive.',
  microsoft: 'Not connected.',
  slack: 'Not connected.',
  whatsapp: 'Not linked. You need your phone with WhatsApp.',
  apple: 'Not connected. Connects iCloud Mail, Contacts, Calendar and Notes.',
};

/** What the user does in the open window: the provider's own act. */
const CONNECT_OPEN_LINE: Readonly<Record<BrowserProvider, string>> = {
  google: 'Sign in to Google in Chrome, then close the window.',
  microsoft: 'Sign in to Microsoft in Chrome, then close the window.',
  slack: 'Sign in to your workspace in Chrome, then close the window.',
  whatsapp: 'Scan the code in Chrome with WhatsApp on your phone, then close the window.',
  apple: 'Sign in to iCloud in Chrome, then close the window.',
};

const CONNECT_CHECKING_LINE: Readonly<Record<BrowserProvider, string>> = {
  google: 'Checking which account is signed in.',
  microsoft: 'Checking which account is signed in.',
  slack: 'Checking which workspace is signed in.',
  whatsapp: 'Checking which number is linked.',
  apple: 'Checking which account is signed in.',
};

/**
 * The state line of the connect block before a sign-in, when the provider holds as many accounts as Brief can connect.
 * It is true for the held account in any state: connected, signed out or stopped.
 */
export function browserConnectLimitLine(provider: BrowserProvider, label: string): string {
  const linked = provider === 'whatsapp';
  const noun = linked ? 'WhatsApp number' : SIGN_IN_ACCOUNT_NOUN[provider].one;
  return `Brief can ${linked ? 'link' : 'connect'} only 1 ${noun}. ${label} is in use.`;
}

/** The state of each step of the connect block, as a screen reader reads it after the step's name. */
export const BROWSER_CONNECT_STEP_STATES = {
  done: 'done',
  now: 'current',
  next: 'not started',
  failed: 'failed',
} as const;

/** The state line of the connect block in a phase. A result uses `browserSignInOutcomeText`. */
export const BROWSER_LAUNCHING_LABEL = 'Launching browser…';

export function browserConnectStateLine(
  provider: BrowserProvider,
  phase: BrowserConnectPhase,
  additionalAccount = false,
): string {
  switch (phase) {
    case 'idle':
      return additionalAccount ? 'Connect another account.' : CONNECT_IDLE_LINE[provider];
    case 'opening':
      return `${BROWSER_LAUNCHING_LABEL} Imports pause until the window closes.`;
    case 'open':
      return CONNECT_OPEN_LINE[provider];
    case 'checking':
      return CONNECT_CHECKING_LINE[provider];
  }
}

/**
 * The state line of a repair session (D1), shown once for all its providers. A session of 1 provider uses that
 * provider's words. A session of several providers says what the user does for each account.
 */
export function browserRepairStateLine(
  providers: readonly BrowserProvider[],
  phase: Exclude<BrowserConnectPhase, 'idle'>,
): string {
  const [only, ...more] = providers;
  if (only && more.length === 0) return browserConnectStateLine(only, phase);
  switch (phase) {
    case 'opening':
      // The opening line is the same for every provider.
      return browserConnectStateLine('google', 'opening');
    case 'open':
      return 'Sign in to each account in Chrome, then close the window.';
    case 'checking':
      return 'Checking which accounts are signed in.';
  }
}

const CONNECT_SECOND_STEP: Readonly<Record<BrowserProvider, string>> = {
  google: 'You sign in',
  microsoft: 'You sign in',
  slack: 'You sign in to your workspace',
  whatsapp: 'You scan the code',
  apple: 'You sign in to iCloud',
};

/** The 4 steps of a sign-in, in order: the browser opens, the user signs in, the user closes the window, Brief checks. */
export function browserConnectSteps(provider: BrowserProvider): readonly [string, string, string, string] {
  return ['Chrome opens', CONNECT_SECOND_STEP[provider], 'You close the window', 'Brief checks'];
}

/** The 1 action of the connect block. WhatsApp links a number where the others connect an account. */
export function browserConnectActionLabel(
  provider: BrowserProvider,
  action: 'connect' | 'try-again' | 'cancel',
): string {
  switch (action) {
    case 'connect':
      return provider === 'whatsapp' ? 'Link' : 'Connect';
    case 'try-again':
      return 'Try again';
    case 'cancel':
      return 'Cancel';
  }
}

/** The 2 rows under the connect block (D6): the first import window, and the facts behind 1 action. */
export const BROWSER_CONNECT_ROWS = {
  window: 'First import reaches back',
  facts: 'Sign-in alerts, passkeys, terms and limits',
  factsAction: 'What to know',
} as const;

/**
 * The writes that each provider supports, named where the user connects (spec "Provider writes stay explicit"). Each
 * write runs only on the user's explicit action; opening a page writes nothing.
 */
export const BROWSER_PROVIDER_WRITES: Readonly<Record<BrowserProvider, string>> = {
  google: 'Brief saves Gmail drafts, sends mail and stars messages in Gmail only when you ask.',
  microsoft: 'Brief saves Outlook drafts, sends mail and sets flags in Outlook only when you ask.',
  slack: 'Brief posts messages and adds reactions in Slack only when you choose them.',
  whatsapp: 'Brief links through WhatsApp Web. It sends messages, files and reactions only when you choose them.',
  apple: 'Brief saves iCloud Mail drafts and sends mail only when you ask. It never changes notes, events or contacts.',
};

/** The accessible name of "What to know", with the provider's name: a page can list several providers. */
export function browserConnectFactsActionName(provider: BrowserProvider): string {
  return `${BROWSER_CONNECT_ROWS.factsAction} about ${BROWSER_PROVIDER_NAMES[provider]}`;
}

/**
 * What "What to know" shows (D6): the facts of the sign-in, the writes of the provider, the read and presence effect
 * for Slack and WhatsApp, and the limits of the source. The Drive disclosure is not here: the Google block shows it at once.
 */
export function browserConnectWhatToKnow(provider: BrowserProvider): string[] {
  return [
    ...browserSignInFacts(provider),
    BROWSER_PROVIDER_WRITES[provider],
    ...(provider === 'slack' || provider === 'whatsapp' ? [BROWSER_SESSION_EFFECT_TEXT[provider]] : []),
    ...BROWSER_SOURCE_LIMITS[provider],
  ];
}

/**
 * True for a failed result that the user can repair: the connect block offers "Try again". The account limit, an
 * account that is connected already and a missing Chrome cannot change with a new sign-in; several signed-in accounts
 * offer the list to choose from instead.
 */
export function browserSignInCanTryAgain(outcome: BrowserSignInOutcome): boolean {
  return (
    outcome === 'nobody-signed-in' ||
    outcome === 'wrong-account' ||
    outcome === 'busy' ||
    outcome === 'timeout' ||
    outcome === 'failed'
  );
}

/**
 * The step that a result marks as failed (D2): 1 the browser opens, 2 you sign in, 3 you close the window, 4 Brief
 * checks. Null when nothing failed: a sign-in that connected, or a cancel, which is the user's choice.
 */
export function browserSignInFailedStep(outcome: BrowserSignInOutcome): 1 | 2 | 3 | 4 | null {
  switch (outcome) {
    case 'connected':
    case 'cancelled':
      return null;
    case 'limit':
    case 'browser-missing':
    case 'busy':
      return 1;
    case 'already-connected':
    case 'nobody-signed-in':
    case 'wrong-account':
      return 2;
    case 'timeout':
      return 3;
    case 'several-signed-in':
    case 'failed':
      return 4;
  }
}
