/**
 * Slack in the Contacts projection (add-slack-source, D117): a Slack profile
 * is a card whose handle, email and phone consolidate with other sources; its
 * real name verifies a Contact's name after Apple and Google card names; a
 * display name is only observed; a bot is a service; the user's own profile is
 * self and never a Contact.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import {
  CONTACT_TARGET,
  settleOwnAddresses,
  stepContactProjection,
  contactProjectionStatus,
} from './contactProjection';
import { getContact } from './contacts';
import { contactRecognitionOf } from './contactRecognition';
import { contactsOfRecord } from './recordContacts';
import { contactName } from '../../shared/web/sourceInspection';
import { ownAddresses, ownWorkAddresses } from './ownAddresses';
import { slackMessage, slackTs, party, ME, TEAM } from '../testing/slack';
import type { SourcePayload, SourcePayloads } from '../../source/contract';

function insert(db: Db, payload: SourcePayload, accountKey: string = payload.source): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, accountKey);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
const profile = (userId: string, over: Partial<SourcePayloads['slack']> = {}): SourcePayload =>
  ({
    source: 'slack',
    type: 'profile',
    nativeKey: `profile:${userId}`,
    teamId: TEAM,
    userId,
    handle: `slack:${TEAM}:${userId}`,
    realName: null,
    displayName: null,
    jobTitle: null,
    email: null,
    phone: null,
    bot: false,
    deactivated: false,
    external: false,
    self: false,
    context: 'work',
    title: userId,
    timestamp: null,
    body: '',
    bodyFormat: 'text',
    bodyStatus: 'source-empty',
    ...over,
  }) as SourcePayload;
const contactOf = (db: Db, kind: string, value: string): string | undefined =>
  (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string } | undefined
  )?.contact_id;
const SLACK_KEY = 'slack:T0FIXTURE:U0ME';
const S = 1_790_000_000;

describe('Slack profiles are cards', () => {
  it("joins Anna's Slack handle, her email from Gmail and her phone from iMessage into one named Contact", async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      insert(
        db,
        profile('U1ANA', {
          realName: 'Anna Lopez',
          displayName: 'anna',
          email: 'anna@example.com',
          phone: '+14155551234',
        }),
        SLACK_KEY,
      );
      insert(
        db,
        slackMessage({
          conversation: 'D1',
          kind: 'im',
          ts: slackTs(S),
          from: party('U1ANA', 'anna'),
          to: [party('U1ANA', 'anna')],
        }),
        SLACK_KEY,
      );
      const gmail = fixturePayload('g1', 'gmail') as SourcePayloads['gmail'];
      insert(db, {
        ...gmail,
        participants: [{ role: 'sender', kind: 'email', value: 'anna@example.com', name: 'A. Lopez' }],
      });
      const imsg = fixturePayload('i1', 'imessage') as SourcePayloads['imessage'];
      const h = { handle: '+14155551234', kind: 'phone' as const, value: '+14155551234' };
      insert(db, {
        ...imsg,
        chat: { ...imsg.chat, members: [h] },
        participants: [
          { role: 'sender', self: false, handle: h },
          { role: 'to', self: true, handle: null },
        ],
      });
      await drain(db);
      const id = contactOf(db, 'handle', `slack:${TEAM.toLowerCase()}:u1ana`);
      expect(id).toBeDefined();
      expect(contactRecognitionOf(db, [id!]).get(id!)).toMatchObject({
        status: 'known',
        nameKnown: true,
        officialNameSource: 'profile',
      });
      expect(id).toBeDefined();
      expect(contactOf(db, 'email', 'anna@example.com')).toBe(id);
      expect(contactOf(db, 'phone', '+14155551234')).toBe(id);
      expect(getContact(db, id!)?.displayName).toBe('Anna Lopez');
      expect(getContact(db, id!)?.contentCount).toBe(3);
    } finally {
      db.close();
    }
  });

  it('an address book card name outranks the Slack profile name', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      const card = fixturePayload('card-ana', 'apple-contacts') as SourcePayloads['apple-contacts'];
      insert(db, {
        ...card,
        displayName: 'Anna Maria Lopez',
        identifiers: [{ label: 'work', value: 'anna@example.com', kind: 'email', normalizedValue: 'anna@example.com' }],
      });
      insert(db, profile('U1ANA', { realName: 'Anna Lopez', email: 'anna@example.com' }), SLACK_KEY);
      await drain(db);
      expect(getContact(db, contactOf(db, 'email', 'anna@example.com')!)?.displayName).toBe('Anna Maria Lopez');
    } finally {
      db.close();
    }
  });

  it('makes a bot a service and keeps a deactivated colleague a person', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      insert(db, profile('B0DEPLOY', { realName: 'deploy-bot', bot: true }), SLACK_KEY);
      insert(db, profile('U4OLD', { realName: 'Old Timer', deactivated: true }), SLACK_KEY);
      insert(
        db,
        slackMessage({ conversation: 'C1', ts: slackTs(S), from: party('B0DEPLOY', 'deploy-bot') }),
        SLACK_KEY,
      );
      await drain(db);
      const kind = (id: string): string =>
        (
          db
            .prepare('SELECT entity_kind k FROM contact_identities WHERE contact_id=? ORDER BY identity_kind LIMIT 1')
            .get(id) as { k: string }
        ).k;
      expect(kind(contactOf(db, 'handle', `slack:${TEAM.toLowerCase()}:b0deploy`)!)).toBe('service');
      expect(kind(contactOf(db, 'handle', `slack:${TEAM.toLowerCase()}:u4old`)!)).toBe('person');
    } finally {
      db.close();
    }
  });

  it("the user's own profile is self: never a Contact, and its email is an own, work-capable address", async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      insert(db, profile('U0ME', { realName: 'Fixture User', email: 'me@acme.example', self: true }), SLACK_KEY);
      insert(db, slackMessage({ conversation: 'C1', ts: slackTs(S), from: ME }), SLACK_KEY);
      await drain(db);
      expect(contactOf(db, 'handle', `slack:${TEAM.toLowerCase()}:u0me`)).toBeUndefined();
      expect((db.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n).toBe(0);
      expect(ownAddresses(db)).toContain('me@acme.example');
      expect(ownWorkAddresses(db)).toContain('me@acme.example');
      // The own-address set already applied this address, so settling again finds no change.
      expect(settleOwnAddresses(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('a display name alone does not name a card-backed Contact', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      insert(db, profile('U2DEV', { realName: 'Dev Patel', displayName: 'devp' }), SLACK_KEY);
      insert(db, slackMessage({ conversation: 'C1', ts: slackTs(S), from: party('U2DEV', 'devp') }), SLACK_KEY);
      await drain(db);
      expect(getContact(db, contactOf(db, 'handle', `slack:${TEAM.toLowerCase()}:u2dev`)!)?.displayName).toBe(
        'Dev Patel',
      );
    } finally {
      db.close();
    }
  });
  // Value: protects=contact-consolidation: only a Slack profile's real name verifies; a profile with a display name and no real name publishes no card name; fails_when=the display name reaches the card and verifies the Contact's name; why_new=review finding on add-slack-source; seam=retrievalMetadata -> publishCard -> contactName
  it('a profile with only a display name publishes no card name, so nothing verifies it', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      insert(db, profile('U3SAM', { displayName: 'samwise', title: 'samwise' }), SLACK_KEY);
      const msg = insert(
        db,
        slackMessage({ conversation: 'C1', ts: slackTs(S), from: party('U3SAM', 'samwise') }),
        SLACK_KEY,
      );
      await drain(db);
      const handle = `slack:${TEAM.toLowerCase()}:u3sam`;
      expect(
        (db.prepare('SELECT projected_name FROM contact_source_cards').get() as { projected_name: string })
          .projected_name,
      ).not.toBe('samwise');
      const contact = contactsOfRecord(db, msg.id).contactOf(`slack:${TEAM}:U3SAM`);
      expect(contact).toMatchObject({ id: contactOf(db, 'handle', handle), verified: false });
      expect(contactName(contact)).toBeNull();
    } finally {
      db.close();
    }
  });
});
