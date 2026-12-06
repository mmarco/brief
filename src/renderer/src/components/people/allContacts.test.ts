/** restructure-people-three-tabs task 6.1: the text of an All contacts row. */
import { describe, expect, it } from 'vitest';
import type { ContactAttention } from '../../../../shared/web/attention';
import type { ContactSummary } from '../../../../shared/web/types';
import { attentionCellText, firstNameOf, manageAttentionHref, personFacts } from './allContacts';

const inherited = (level: ContactAttention['level'], source: ContactAttention['source']): ContactAttention => ({
  level,
  explicit: false,
  source,
  inherited: { level, source },
});

describe('attentionCellText', () => {
  it('names the level and the source an inherited level comes from', () => {
    expect(attentionCellText(inherited('always', { kind: 'favorites' }), 'Ana Lima')).toEqual({
      text: 'Always · from Favorites',
      explicit: false,
    });
    expect(
      attentionCellText(inherited('always', { kind: 'group', groupId: 'g', name: 'Design team', rank: 1 }), 'Maya Chen')
        .text,
    ).toBe('Always · from Design team');
    expect(attentionCellText(inherited('priorities', { kind: 'everyone' }), 'Olivia Park').text).toBe(
      'By priority · from Everyone else',
    );
    expect(attentionCellText(inherited('never', { kind: 'services' }), 'Billing').text).toBe('Never · from Services');
    expect(attentionCellText(inherited('never', { kind: 'unknown' }), '+1 555 0171').text).toBe(
      'Never · from Unknown senders',
    );
  });

  it('says a personal choice was set for the person, by first name', () => {
    expect(
      attentionCellText(
        {
          level: 'never',
          explicit: true,
          source: { kind: 'personal' },
          inherited: { level: 'priorities', source: { kind: 'everyone' } },
        },
        'Tom Keller',
      ),
    ).toEqual({ text: 'Never · set for Tom', explicit: true });
  });
});

describe('firstNameOf', () => {
  it('takes the first word of a name and keeps an identifier whole', () => {
    expect(firstNameOf('Tom Keller')).toBe('Tom');
    expect(firstNameOf('Cher')).toBe('Cher');
    expect(firstNameOf('  Ana   Lima ')).toBe('Ana');
    expect(firstNameOf('dave@gmail.com')).toBe('dave@gmail.com');
    expect(firstNameOf('+1 555 0171')).toBe('+1 555 0171');
    expect(firstNameOf('')).toBe('this person');
  });
});

describe('personFacts', () => {
  const person = (over: Partial<ContactSummary>): ContactSummary => ({
    id: 'c1',
    displayName: 'Ana Lima',
    avatarUri: null,
    lastInteractionAt: null,
    contentCount: 2104,
    identityCount: 4,
    status: 'known',
    ...over,
  });
  it('lists relationship, identities, items and Groups', () => {
    expect(
      personFacts(
        person({
          relationship: 'Partner',
          groups: [
            { id: 'g1', name: 'Family', level: 'forward', rank: 1 },
            { id: 'g2', name: 'Book club', level: 'usual', rank: 2 },
          ],
        }),
      ),
    ).toBe('Partner · 4 identities · 2,104 items · Family, Book club');
  });
  it('says No group, and uses the singular', () => {
    expect(personFacts(person({ identityCount: 1, contentCount: 1 }))).toBe('1 identity · 1 item · No group');
  });
  it('marks an Unknown sender and a service', () => {
    expect(personFacts(person({ status: 'unknown', identityCount: 1, contentCount: 3 }))).toBe(
      'Unknown sender · 1 identity · 3 items · No group',
    );
    expect(personFacts(person({ kind: 'service', identityCount: 2, contentCount: 30 }))).toBe(
      'Service · 2 identities · 30 items · No group',
    );
  });
});

describe('manageAttentionHref', () => {
  it('opens the board on the Contact or the Group', () => {
    expect(manageAttentionHref({ kind: 'contact', id: 'c1' })).toBe('/contacts?view=attention&focus=contact%3Ac1');
    expect(manageAttentionHref({ kind: 'group', id: 'g1' })).toBe('/contacts?view=attention&focus=group%3Ag1');
  });
});
