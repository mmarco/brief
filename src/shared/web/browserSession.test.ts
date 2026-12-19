import { describe, expect, it } from 'vitest';
import {
  BROWSER_CONNECT_ROWS,
  BROWSER_CONNECT_TITLES,
  BROWSER_DRIVE_DISCLOSURE,
  BROWSER_PROVIDERS,
  BROWSER_SESSION_EFFECT_TEXT,
  BROWSER_SIGN_IN_OUTCOMES,
  BROWSER_PROVIDER_WRITES,
  BROWSER_SOURCE_LIMITS,
  browserConnectActionLabel,
  browserConnectStateLine,
  browserConnectSteps,
  browserConnectWhatToKnow,
  browserRepairStateLine,
  browserSignInCanTryAgain,
  browserSignInFacts,
  browserSignInFailedStep,
  browserSignInOutcomeText,
  type BrowserSignInOutcome,
} from './browserSession';

// Value: protects=the connect block states each sign-in result in plain words (clarify-source-connection-settings D2,
// SBA "The connect block states the result of a sign-in"); fails_when=an outcome has no text, a text shows a code, or
// WhatsApp says "connected"; why_new=task 2.2; seam=none
describe('browserSignInOutcomeText', () => {
  it('has a text for each of the 11 outcomes and each of the 5 providers', () => {
    expect(BROWSER_SIGN_IN_OUTCOMES).toHaveLength(11);
    for (const provider of BROWSER_PROVIDERS)
      for (const outcome of BROWSER_SIGN_IN_OUTCOMES) {
        const text = browserSignInOutcomeText(outcome, provider, { label: 'ada@example.com' });
        expect(text.length).toBeGreaterThan(0);
        expect(text).toMatch(/\.$/);
      }
  });

  it('says why nobody was connected when the window closed', () => {
    expect(browserSignInOutcomeText('nobody-signed-in', 'microsoft')).toBe(
      'Not connected. No Microsoft account was signed in when the window closed.',
    );
    expect(browserSignInOutcomeText('nobody-signed-in', 'whatsapp')).toBe(
      'Not linked. No number was linked when the window closed.',
    );
  });

  it('says "linked" for WhatsApp and "connected" for the others', () => {
    for (const outcome of BROWSER_SIGN_IN_OUTCOMES) {
      const whatsapp = browserSignInOutcomeText(outcome, 'whatsapp', { label: '+1 555 0100' });
      expect(whatsapp).not.toMatch(/connect/i);
      if (outcome !== 'busy' && outcome !== 'several-signed-in') expect(whatsapp).toMatch(/linked/i);
      for (const provider of BROWSER_PROVIDERS.filter((each) => each !== 'whatsapp'))
        expect(browserSignInOutcomeText(outcome, provider)).not.toMatch(/\blinked\b/i);
    }
    expect(browserSignInOutcomeText('connected', 'whatsapp')).toBe('Linked.');
    expect(browserSignInOutcomeText('connected', 'google', { label: 'ada@example.com' })).toBe(
      'ada@example.com is connected.',
    );
  });

  it('holds the label of the connected account for limit', () => {
    expect(browserSignInOutcomeText('limit', 'apple', { label: 'ada@icloud.com' })).toContain('ada@icloud.com');
    expect(browserSignInOutcomeText('limit', 'whatsapp', { label: '+1 555 0100' })).toContain('+1 555 0100');
  });

  it('holds no code, no outcome name and no provider id', () => {
    // Outcome names that are plain words ("connected", "busy") can appear; the hyphenated ids and lowercase provider
    // ids cannot.
    const codes = [...BROWSER_SIGN_IN_OUTCOMES.filter((each) => each.includes('-')), 'timeout', ...BROWSER_PROVIDERS];
    for (const provider of BROWSER_PROVIDERS)
      for (const outcome of BROWSER_SIGN_IN_OUTCOMES) {
        const text = browserSignInOutcomeText(outcome, provider, { label: 'Ada' });
        for (const code of codes) expect(text).not.toMatch(new RegExp(`\\b${code}\\b`));
        expect(text).not.toMatch(/[A-Z_]{4,}|[a-z]+_[a-z]+|\d{3}/);
      }
  });
});

// Value: protects=the connect block takes every word from 1 owner, so Settings, Setup and Repair sign-ins say the same
// (clarify-source-connection-settings D3, docs/DESIGN.md "Connect block"); fails_when=a title, a state line, a step
// or an action changes or WhatsApp says "connect"; why_new=task 3.1; seam=none
describe('connect block texts', () => {
  it('names what each provider connects in the title', () => {
    expect(BROWSER_CONNECT_TITLES).toEqual({
      google: 'Connect a Google account',
      microsoft: 'Connect a Microsoft account',
      slack: 'Connect a Slack workspace',
      whatsapp: 'Link a WhatsApp number',
      apple: 'Connect your Apple Account',
    });
  });

  it('says "Not connected" before a sign-in, with the apps that a sign-in connects', () => {
    expect(BROWSER_PROVIDERS.map((provider) => browserConnectStateLine(provider, 'idle'))).toEqual([
      'Not connected. Connects Gmail, Calendar, Contacts and Drive.',
      'Not connected.',
      'Not connected.',
      'Not linked. You need your phone with WhatsApp.',
      'Not connected. Connects iCloud Mail, Contacts, Calendar and Notes.',
    ]);
  });

  it('gives the state line of each phase in the provider’s own words', () => {
    for (const provider of BROWSER_PROVIDERS)
      expect(browserConnectStateLine(provider, 'opening')).toBe(
        'Launching browser… Imports pause until the window closes.',
      );
    expect(BROWSER_PROVIDERS.map((provider) => browserConnectStateLine(provider, 'open'))).toEqual([
      'Sign in to Google in Chrome, then close the window.',
      'Sign in to Microsoft in Chrome, then close the window.',
      'Sign in to your workspace in Chrome, then close the window.',
      'Scan the code in Chrome with WhatsApp on your phone, then close the window.',
      'Sign in to iCloud in Chrome, then close the window.',
    ]);
    expect(browserConnectStateLine('microsoft', 'checking')).toBe('Checking which account is signed in.');
    expect(browserConnectStateLine('whatsapp', 'checking')).toBe('Checking which number is linked.');
  });

  // Value: protects=the repair session shows its phase once (task 6.2); fails_when=a session of several providers names
  // only 1 of them, or a session of 1 provider loses its own words; why_new=clarify-source-connection-settings 6.2
  it('gives a repair session 1 state line: the provider’s own words, or the words for several accounts', () => {
    expect(browserRepairStateLine(['whatsapp'], 'open')).toBe(browserConnectStateLine('whatsapp', 'open'));
    expect(browserRepairStateLine(['google', 'slack'], 'opening')).toBe(browserConnectStateLine('slack', 'opening'));
    expect(browserRepairStateLine(['google', 'slack'], 'open')).toBe(
      'Sign in to each account in Chrome, then close the window.',
    );
    expect(browserRepairStateLine(['google', 'slack'], 'checking')).toBe('Checking which accounts are signed in.');
  });

  it('gives 4 steps in order, with the provider’s own second step', () => {
    expect(browserConnectSteps('microsoft')).toEqual([
      'Chrome opens',
      'You sign in',
      'You close the window',
      'Brief checks',
    ]);
    expect(browserConnectSteps('google')[1]).toBe('You sign in');
    expect(browserConnectSteps('whatsapp')[1]).toBe('You scan the code');
    expect(browserConnectSteps('slack')[1]).toBe('You sign in to your workspace');
    expect(browserConnectSteps('apple')[1]).toBe('You sign in to iCloud');
  });

  it('labels the actions, and WhatsApp links where the others connect', () => {
    expect(browserConnectActionLabel('microsoft', 'connect')).toBe('Connect');
    expect(browserConnectActionLabel('whatsapp', 'connect')).toBe('Link');
    expect(browserConnectActionLabel('apple', 'try-again')).toBe('Try again');
    expect(browserConnectActionLabel('slack', 'cancel')).toBe('Cancel');
    expect(BROWSER_CONNECT_ROWS).toEqual({
      window: 'First import reaches back',
      facts: 'Sign-in alerts, passkeys, terms and limits',
      factsAction: 'What to know',
    });
  });

  it('puts the facts, the writes, the read and presence effect and the limits behind "What to know"', () => {
    expect(browserConnectWhatToKnow('apple')).toEqual([
      ...browserSignInFacts('apple'),
      BROWSER_PROVIDER_WRITES.apple,
      ...BROWSER_SOURCE_LIMITS.apple,
    ]);
    expect(browserConnectWhatToKnow('slack')).toEqual([
      ...browserSignInFacts('slack'),
      BROWSER_PROVIDER_WRITES.slack,
      BROWSER_SESSION_EFFECT_TEXT.slack,
      ...BROWSER_SOURCE_LIMITS.slack,
    ]);
    expect(browserConnectWhatToKnow('google')).not.toContain(BROWSER_DRIVE_DISCLOSURE);
  });

  // Value: protects=each write that a provider supports is named where the user connects (spec "Provider writes stay
  // explicit", review F13); fails_when=Outlook sending or flags, Gmail drafts, sending or stars, or Slack and WhatsApp
  // messages and reactions are not named; why_new=CSCS review F13; seam=none
  it('names each write of the provider in "What to know"', () => {
    expect(BROWSER_PROVIDER_WRITES).toEqual({
      google: 'Brief saves Gmail drafts, sends mail and stars messages in Gmail only when you ask.',
      microsoft: 'Brief saves Outlook drafts, sends mail and sets flags in Outlook only when you ask.',
      slack: 'Brief posts messages and adds reactions in Slack only when you choose them.',
      whatsapp: 'Brief links through WhatsApp Web. It sends messages, files and reactions only when you choose them.',
      apple:
        'Brief saves iCloud Mail drafts and sends mail only when you ask. It never changes notes, events or contacts.',
    });
    for (const provider of ['google', 'microsoft', 'slack', 'whatsapp', 'apple'] as const)
      expect(browserConnectWhatToKnow(provider)).toContain(BROWSER_PROVIDER_WRITES[provider]);
  });

  it('says "linked" and never "connect" for WhatsApp, and holds no code', () => {
    const phases = ['idle', 'opening', 'open', 'checking'] as const;
    const whatsapp = [
      BROWSER_CONNECT_TITLES.whatsapp,
      ...phases.map((phase) => browserConnectStateLine('whatsapp', phase)),
      ...browserConnectSteps('whatsapp'),
      browserConnectActionLabel('whatsapp', 'connect'),
    ];
    for (const text of whatsapp) expect(text).not.toMatch(/connect/i);
    for (const provider of BROWSER_PROVIDERS)
      for (const phase of phases) expect(browserConnectStateLine(provider, phase)).not.toMatch(/[a-z]+-[a-z]+|_/);
  });
});

describe('browserSignInFailedStep', () => {
  it('names the failed step of each failed outcome, and none for a sign-in that connected or a cancel', () => {
    const steps: Record<BrowserSignInOutcome, 1 | 2 | 3 | 4 | null> = {
      connected: null,
      cancelled: null,
      'already-connected': 2,
      'nobody-signed-in': 2,
      'wrong-account': 2,
      limit: 1,
      'several-signed-in': 4,
      'browser-missing': 1,
      busy: 1,
      timeout: 3,
      failed: 4,
    };
    for (const outcome of BROWSER_SIGN_IN_OUTCOMES) expect(browserSignInFailedStep(outcome)).toBe(steps[outcome]);
  });
});

describe('browserSignInCanTryAgain', () => {
  it('offers "Try again" only after a failure that the user can repair', () => {
    const repairable = BROWSER_SIGN_IN_OUTCOMES.filter(browserSignInCanTryAgain);
    expect(repairable).toEqual(['nobody-signed-in', 'wrong-account', 'busy', 'timeout', 'failed']);
  });
});
