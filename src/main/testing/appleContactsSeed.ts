/**
 * Test-only: the earlier local Apple Contacts data of a profile, as the removed Contacts.framework reader of this Mac
 * left it (add-browser-session-sources task 17.10): 1 source account keyed by the local store, and 5 cards committed
 * through the real ingestion, mapper and repository.
 *
 * The cards line up with the imsg fixture stub (seeds/imsg-fixture/imsg-stub.sh):
 *
 *   Dr. Anna Maria Lopez Jr.   +14155551234 and +14155559876
 *   Alice Chen                 alice@example.com
 *   Sam Park, Jo Park          both on home (617) 555-0100: 2 cards, 1 number
 *   Bruno Costa                a Brazilian number, +55 11 91234-5678
 */
import type { Db } from '../../db';
import { appleContactsRepository } from '../../db/apple/appleContactsRepository';
import { completeAppleContactsCutover } from '../../db/apple/appleContactsCards';
import {
  beginSourceOperation,
  ensureSourceAccount,
  setSourceEnabled,
  type SourceAccount,
} from '../../db/source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { RawContact } from '../../connectors/apple-contacts/rawContact';
import { mapAppleContactsCard } from '../../connectors/apple-contacts/source-mapper';

/** The account key of the removed reader's fixture address book. */
export const LOCAL_CONTACTS_ACCOUNT = 'fixture:contacts-v1';
/** The stream of the removed reader. */
export const LOCAL_CONTACTS_STREAM = 'cards';

function card(over: Partial<RawContact> & Pick<RawContact, 'identifier' | 'givenName' | 'familyName'>): RawContact {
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

/** The 5 cards of the earlier local address book. */
export const LOCAL_CONTACTS_CARDS: readonly RawContact[] = Object.freeze([
  card({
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
      { label: 'home', value: '+1 (415) 555-9876' },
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
  card({
    identifier: 'FIXTURE-ALICE',
    givenName: 'Alice',
    familyName: 'Chen',
    emailAddresses: [{ label: 'home', value: 'alice@example.com' }],
  }),
  card({
    identifier: 'FIXTURE-SAM',
    givenName: 'Sam',
    familyName: 'Park',
    phoneNumbers: [{ label: 'home', value: '+1 (617) 555-0100' }],
  }),
  card({
    identifier: 'FIXTURE-JO',
    givenName: 'Jo',
    familyName: 'Park',
    phoneNumbers: [{ label: 'home', value: '+1 617-555-0100' }],
  }),
  card({
    identifier: 'FIXTURE-BRUNO',
    givenName: 'Bruno',
    familyName: 'Costa',
    phoneNumbers: [{ label: 'mobile', value: '+55 11 91234-5678' }],
  }),
]);

type Operation = { generation: number; ingestion_operation_id: string | null };

/**
 * Commits `cards` to the account in 1 terminal batch under `operation` (a new operation of the local stream by
 * default). Returns the operation. Throws as the ingestion does, for example for an operation that a Disconnect fenced.
 */
export function importLocalAppleContacts(
  db: Db,
  accountId: string,
  operation: Operation = beginSourceOperation(db, accountId, LOCAL_CONTACTS_STREAM),
  cards: readonly RawContact[] = LOCAL_CONTACTS_CARDS,
): Operation {
  new SourceIngestion(
    db,
    { 'apple-contacts': appleContactsRepository },
    { limits: { records: 20_000, bytes: 64 * 1024 * 1024 } },
  ).accept(
    {
      contractVersion: 1,
      source: 'apple-contacts',
      accountId,
      streamId: LOCAL_CONTACTS_STREAM,
      ingestionOperationId: operation.ingestion_operation_id!,
      generation: operation.generation,
      batchId: `local-contacts-${operation.generation}`,
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: cards.map((c) => ({ type: 'upsert' as const, payload: mapAppleContactsCard(c, 'US') })),
    },
    'available',
  );
  return operation;
}

/** Seeds the earlier local Apple Contacts data: the enabled account, its 5 cards and a complete import. */
export function seedLocalAppleContacts(db: Db): SourceAccount {
  const account = ensureSourceAccount(db, 'apple-contacts', LOCAL_CONTACTS_ACCOUNT);
  setSourceEnabled(db, account.id, true);
  importLocalAppleContacts(db, account.id);
  completeAppleContactsCutover(db, account.id, Date.now());
  return account;
}
