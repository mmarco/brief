import { describe, expect, it } from 'vitest';
import type { SignedInIdentity } from './identity';
import { createSignedInChoices } from './signedInChoices';

const id = (accountKey: string, provider: SignedInIdentity['provider'] = 'google'): SignedInIdentity => ({
  provider,
  accountKey,
  label: accountKey,
  tenant: null,
});

// Value: protects=Settings lists the signed-in sessions that a Connect did not bind (labels and keys only), each
// bound or dismissed session leaves the list, and a later sign-in result replaces it; fails_when=a bound session stays
// offered or the list holds anything but the label and key; why_new=first real app import 2026-12-06; seam=none
describe('the signed-in sessions that the user chooses from (D3)', () => {
  it('offers the sessions of a several-signed-in result, drops each that is bound, and forgets them on Not now', () => {
    const choices = createSignedInChoices();
    expect(choices.list()).toEqual([]);
    choices.record('google', { kind: 'several-signed-in', identities: [id('ada@example.com'), id('bo@example.com')] });
    expect(choices.list()).toEqual([
      {
        provider: 'google',
        source: 'gmail',
        accounts: [
          { accountKey: 'ada@example.com', label: 'ada@example.com' },
          { accountKey: 'bo@example.com', label: 'bo@example.com' },
        ],
      },
    ]);
    choices.record('google', { kind: 'signed-in', identity: id('ada@example.com') });
    expect(choices.list()[0]?.accounts.map((a) => a.accountKey)).toEqual(['bo@example.com']);
    choices.record('google', { kind: 'already-connected', identity: id('bo@example.com') });
    expect(choices.list()).toEqual([]);

    choices.record('microsoft', {
      kind: 'several-signed-in',
      identities: [id('t:a@x.test', 'microsoft'), id('t:b@x.test', 'microsoft')],
    });
    expect(choices.list()[0]).toMatchObject({ provider: 'microsoft', source: 'outlook-mail' });
    choices.dismiss('microsoft');
    expect(choices.list()).toEqual([]);
  });

  // Value: protects=a Slack, WhatsApp or Apple session from before the window is not stranded after finding 10 (the
  // user's click binds it); fails_when=those providers have no choice, so Connect can never bind such a session without
  // a new sign-in; why_new=real app re-run 2026-12-07 (3 providers stayed unconnected); seam=none
  it('offers the Slack, WhatsApp and Apple sessions through the Connect of their source', () => {
    const choices = createSignedInChoices();
    choices.record('slack', { kind: 'several-signed-in', identities: [id('a', 'slack'), id('b', 'slack')] });
    choices.record('whatsapp', { kind: 'several-signed-in', identities: [id('+15550001111', 'whatsapp')] });
    choices.record('apple', { kind: 'several-signed-in', identities: [id('ada@icloud.test', 'apple')] });
    expect(choices.list().map((each) => [each.provider, each.source, each.accounts.length])).toEqual([
      ['slack', 'slack', 2],
      ['whatsapp', 'whatsapp', 1],
      ['apple', 'apple-mail', 1],
    ]);
  });
});
