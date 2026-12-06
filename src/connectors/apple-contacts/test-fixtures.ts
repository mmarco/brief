/**
 * An in-process Contacts.framework fake for `BRIEF_CONTACTS_FIXTURE=1`
 * (docs/designs/contact-docs.md §4.11): a deterministic address book, no TCC
 * grant, ignored unless `isDev`. (It once mirrored a Calendar fixture; Apple
 * Calendar has none any more — its evidence is a real-store run.)
 *
 * The cards line up with the imsg fixture stub (seeds/imsg-fixture/imsg-stub.sh),
 * so an e2e run with both fixtures links the stub's messages to cards:
 *
 *   Dr. Anna Maria Lopez Jr.   +14155551234 (imsg chat 1); her second phone is gone on the 2nd fetch
 *   Alice Chen                 alice@example.com (imsg chat 2)
 *   Sam Park, Jo Park          both on home (617) 555-0100: two cards, one number (D9)
 *   Bruno Costa                a Brazilian number, +55 11 91234-5678
 *
 * Every number carries its country code, so the documents come out the same
 * whatever the Mac's region is. Local forms are tested with an explicit region
 * in src/shared/node/phone.test.ts.
 *
 * The `groups` book (`BRIEF_CONTACTS_FIXTURE=groups`, complete-uat-ws04 D7)
 * holds the same cards plus two acquired Contact Groups: "UAT Family" (Sam and
 * Jo Park) and "UAT Work" (Anna and a member key that matches no card).
 */

import { toE164 } from '../../shared/node/phone.js';
import type { NativeContactGroup, NativeContacts, RawContact } from './native/index.js';

/** Which fake address book: the cards alone, or the cards with acquired Groups. */
export type ContactsFixtureBook = 'default' | 'groups';

/** Anna's second phone, which Contacts.app "loses" after the first fetch. */
const FIXTURE_DROPPED_PHONE = '+1 (415) 555-9876';

/** The `groups` book's Contact Groups; "UAT Work" names one card the book does not hold. */
const FIXTURE_GROUPS: readonly NativeContactGroup[] = [
  { nativeId: 'FIXTURE-GROUP-FAMILY', name: 'UAT Family', memberNativeIds: ['FIXTURE-SAM', 'FIXTURE-JO'] },
  { nativeId: 'FIXTURE-GROUP-WORK', name: 'UAT Work', memberNativeIds: ['FIXTURE-ANNA', 'FIXTURE-NO-CARD'] },
];

function raw(over: Partial<RawContact> & Pick<RawContact, 'identifier' | 'givenName' | 'familyName'>): RawContact {
  return {
    middleName: '',
    nickname: '',
    namePrefix: '',
    nameSuffix: '',
    organizationName: '',
    jobTitle: '',
    departmentName: '',
    emailAddresses: [],
    phoneNumbers: [],
    urlAddresses: [],
    postalAddresses: [],
    birthday: null,
    socialProfiles: [],
    instantMessageAddresses: [],
    contactRelations: [],
    dates: [],
    imageData: null,
    modifiedAtMs: 0,
    ...over,
  };
}

function addressBook(fetch: number): RawContact[] {
  return [
    raw({
      identifier: 'FIXTURE-ANNA',
      givenName: 'Anna',
      middleName: 'Maria',
      familyName: 'Lopez',
      namePrefix: 'Dr.',
      nameSuffix: 'Jr.',
      nickname: 'Annie',
      organizationName: 'Acme Corp',
      jobTitle: 'Finance Director',
      departmentName: 'Finance',
      emailAddresses: [{ label: 'work', value: 'anna@acme.example' }],
      phoneNumbers: [
        { label: 'mobile', value: '+1 (415) 555-1234' },
        ...(fetch === 1 ? [{ label: 'home', value: FIXTURE_DROPPED_PHONE }] : []),
      ],
      birthday: '0000-03-04',
      postalAddresses: ['221 Five Corners Rd\nCenterville MA 02632'],
      urlAddresses: ['https://acme.example/anna'],
      socialProfiles: [
        { label: null, service: 'LinkedIn', username: 'annalopez', url: 'https://linkedin.com/in/annalopez' },
      ],
      instantMessageAddresses: [{ label: 'work', service: 'Skype', username: 'anna.lopez' }],
      contactRelations: [{ label: 'sister', name: 'Maria Lopez' }],
      dates: [{ label: 'anniversary', date: '2010-06-12' }],
    }),
    raw({
      identifier: 'FIXTURE-ALICE',
      givenName: 'Alice',
      familyName: 'Chen',
      emailAddresses: [{ label: 'home', value: 'alice@example.com' }],
    }),
    raw({
      identifier: 'FIXTURE-SAM',
      givenName: 'Sam',
      familyName: 'Park',
      phoneNumbers: [{ label: 'home', value: '+1 (617) 555-0100' }],
    }),
    raw({
      identifier: 'FIXTURE-JO',
      givenName: 'Jo',
      familyName: 'Park',
      phoneNumbers: [{ label: 'home', value: '+1 617-555-0100' }],
    }),
    raw({
      identifier: 'FIXTURE-BRUNO',
      givenName: 'Bruno',
      familyName: 'Costa',
      phoneNumbers: [{ label: 'mobile', value: '+55 11 91234-5678' }],
    }),
  ];
}

export function createContactsFixture(book: ContactsFixtureBook = 'default'): NativeContacts {
  let fetches = 0;
  const groups = (): NativeContactGroup[] =>
    book === 'groups' ? FIXTURE_GROUPS.map((group) => ({ ...group, memberNativeIds: [...group.memberNativeIds] })) : [];
  // Predicates read the latest address book without counting as a fetch.
  const current = (): RawContact[] => addressBook(Math.max(fetches, 1));
  const byPhone = (phone: string): RawContact[] => {
    const wanted = toE164(phone, 'US');
    if (wanted === null) return [];
    return current().filter((c) => c.phoneNumbers.some((p) => toE164(p.value, 'US') === wanted));
  };
  return {
    getAuthStatus: () => 'authorized',
    requestAccess: async () => 'authorized',
    fetchAllContacts: async () => {
      fetches += 1;
      return addressBook(fetches);
    },
    fetchBoundedSnapshot: async (maxCards, maxBytes) => {
      fetches += 1;
      const cards = addressBook(fetches);
      if (cards.length > maxCards || Buffer.byteLength(JSON.stringify(cards)) > maxBytes)
        throw new Error('contacts-snapshot-limit');
      return {
        cards,
        complete: true,
        changed: false,
        authorization: 'authorized',
        groups: groups(),
        groupsComplete: true,
      };
    },
    findContactsByName: async (name) =>
      current().filter((c) => `${c.givenName} ${c.familyName}`.toLowerCase().includes(name.toLowerCase())),
    findContactByIdentifier: async (identifier) => current().find((c) => c.identifier === identifier) ?? null,
    findContactsByEmail: async (email) =>
      current().filter((c) => c.emailAddresses.some((e) => e.value.toLowerCase() === email.toLowerCase())),
    findContactsByPhone: async (phone) => byPhone(phone),
    subscribeChanges: () => () => {},
    getCurrentUserMe: () => null,
  };
}
