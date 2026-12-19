import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { teamsDetailFacts } from './teamsDetailFacts';
import { TeamsStore } from './store';
import { observedTeamsParticipants, recordTeamsVerifiedEmail } from './teamsContacts';
import { upsertIdentity } from '../contacts/contactIdentities';
import { setContactHidden } from '../contacts/contactProfiles';

const first = '72f988bf-86f1-41af-91ab-2d7cd011db47:ada@example.org';
const second = '82f988bf-86f1-41af-91ab-2d7cd011db47:ada@example.org';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  for (const key of [first, second]) {
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@example.org', key.split(':')[0]);
    new TeamsStore(db, key).commit({
      accountKey: key,
      stream: 'chat',
      previous: null,
      next: '1',
      conversations: [{ id: 'same', kind: 'group', name: 'Chat', members: [{ id: 'native-1', name: 'Avery Park' }] }],
      messages: [],
    });
  }
});
afterEach(() => db.close());

it('keeps observed names as suggestions and never claims a complete roster', () => {
  expect(observedTeamsParticipants(db, first, 'same')).toEqual({
    members: [{ nativeId: 'native-1', name: 'Avery Park', contactId: null, verified: false }],
    complete: false,
  });
});

it('links only a tenant scoped verified identity and not a matching name in another tenant', () => {
  const known = upsertIdentity(
    db,
    { kind: 'email', value: 'avery@example.org' },
    { name: 'Avery Park', source: 'card' },
    1,
  );
  recordTeamsVerifiedEmail(db, first, 'same', 'native-1', 'avery@example.org');
  expect(observedTeamsParticipants(db, first, 'same').members[0]).toMatchObject({
    verified: true,
    contactId: known.contact_id,
  });
  expect(observedTeamsParticipants(db, second, 'same').members[0]).toMatchObject({ verified: false });
  expect(() => recordTeamsVerifiedEmail(db, first, 'same', 'absent', 'avery@example.org')).toThrow();
});

it('does not resolve a shared or hidden email holder as one Teams person', () => {
  const known = upsertIdentity(
    db,
    { kind: 'email', value: 'avery@example.org' },
    { name: 'Avery Park', source: 'card' },
    1,
  );
  recordTeamsVerifiedEmail(db, first, 'same', 'native-1', 'avery@example.org');
  expect(observedTeamsParticipants(db, first, 'same').members[0]?.contactId).toBe(known.contact_id);
  db.prepare(
    "UPDATE contact_identity_holders SET shared=1 WHERE identity_kind='email' AND identity_value='avery@example.org'",
  ).run();
  expect(observedTeamsParticipants(db, first, 'same').members[0]?.contactId).toBeNull();
  db.prepare(
    "UPDATE contact_identity_holders SET shared=0 WHERE identity_kind='email' AND identity_value='avery@example.org'",
  ).run();
  setContactHidden(db, known.contact_id, true, 2);
  expect(observedTeamsParticipants(db, first, 'same').members[0]?.contactId).toBeNull();
});

it('leaves a verified email ambiguous when two Contacts hold it', () => {
  const firstHolder = upsertIdentity(
    db,
    { kind: 'email', value: 'avery@example.org' },
    { name: 'Avery Park', source: 'card' },
    1,
  );
  const secondHolder = upsertIdentity(
    db,
    { kind: 'email', value: 'other@example.org' },
    { name: 'Other Person', source: 'card' },
    1,
  );
  recordTeamsVerifiedEmail(db, first, 'same', 'native-1', 'avery@example.org');
  expect(observedTeamsParticipants(db, first, 'same').members[0]?.contactId).toBe(firstHolder.contact_id);
  db.prepare(
    "INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES('email','avery@example.org',?,1)",
  ).run(secondHolder.contact_id);
  expect(observedTeamsParticipants(db, first, 'same').members[0]?.contactId).toBeNull();
});

it('accepts an exact verified email in a committed member page and withdraws it when the member disappears', () => {
  const store = new TeamsStore(db, first);
  store.commit({
    accountKey: first,
    stream: 'chat',
    previous: '1',
    next: '2',
    conversations: [
      {
        id: 'same',
        kind: 'group',
        name: 'Chat',
        members: [{ id: 'native-1', name: 'Avery Park', verifiedEmail: 'avery@example.org' }],
      },
    ],
    messages: [],
  });
  expect(observedTeamsParticipants(db, first, 'same').members[0]?.verified).toBe(true);
  store.commit({
    accountKey: first,
    stream: 'chat',
    previous: '2',
    next: '3',
    conversations: [{ id: 'same', kind: 'group', name: 'Chat', members: [] }],
    messages: [],
  });
  expect(observedTeamsParticipants(db, first, 'same').members).toEqual([]);
});

it('reports an observed author even when the member page has no roster entry', () => {
  new TeamsStore(db, first).commit({
    accountKey: first,
    stream: 'chat',
    previous: '1',
    next: '2',
    conversations: [{ id: 'same', kind: 'group', name: 'Chat', members: [] }],
    messages: [
      {
        id: 'message',
        conversation: 'same',
        author: 'native-2',
        body: 'Hi',
        sentAt: 10,
        revision: 10,
        parent: null,
        deleted: false,
        mentions: [],
        files: [],
        reactions: [],
      },
    ],
  });
  expect(observedTeamsParticipants(db, first, 'same')).toEqual({
    members: [{ nativeId: 'native-2', name: 'Unknown participant', contactId: null, verified: false }],
    complete: false,
  });
});

it('links a shared Teams reader sender only through a visible unique verified holder in that conversation', () => {
  new TeamsStore(db, first).commit({
    accountKey: first,
    stream: 'chat',
    previous: '1',
    next: '2',
    conversations: [],
    messages: [
      {
        id: 'sender-post',
        conversation: 'same',
        author: 'native-1',
        body: 'Hi',
        sentAt: 10,
        revision: 10,
        parent: null,
        deleted: false,
        mentions: [],
        files: [],
        reactions: [],
      },
    ],
  });
  const record = db.prepare('SELECT account_id AS accountId,conversation,payload FROM teams_messages').get() as {
    accountId: string;
    conversation: string;
    payload: string;
  };
  const sender = () =>
    teamsDetailFacts(db, { ...record, direction: 'incoming', timestamp: 10 }, () => new Set()).participants[0]?.contact;
  const known = upsertIdentity(
    db,
    { kind: 'email', value: 'avery@example.org' },
    { name: 'Avery Park', source: 'card' },
    1,
  );
  recordTeamsVerifiedEmail(db, second, 'same', 'native-1', 'avery@example.org');
  expect(sender()).toBeNull();
  recordTeamsVerifiedEmail(db, first, 'same', 'native-1', 'avery@example.org');
  expect(sender()?.id).toBe(known.contact_id);
  setContactHidden(db, known.contact_id, true, 3);
  expect(sender()).toBeNull();
});
