import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord } from '../source/sourceRecords';
import { foldTokens, findPeople, resolvePeople, RESOLVER_CANDIDATES, RESOLVER_MAX_WORDS } from './personResolution';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { mergeContacts, splitContactIdentity } from './contactDecisions';
import { currentSourceContactStats } from './contacts';
import { searchKeyFor } from './contactIdentityNames';
import { contactRecognitionOf } from './contactRecognition';

let seq = 0;
function card(
  db: Db,
  name: string,
  identifiers: { kind: 'email' | 'phone'; value: string }[],
  source: 'apple-contacts' | 'google-contacts' = 'apple-contacts',
  accountKey = 'book',
): string {
  const account = ensureSourceAccount(db, source, accountKey);
  const key = `card-${++seq}`;
  putSourceRecord(db, {
    id: key,
    account_id: account.id,
    native_key: key,
    kind: source,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  });
  db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(`person-${key}`, name);
  db.prepare('INSERT INTO contact_source_cards VALUES(?,?,?,?,?,?,?,?)').run(
    key,
    account.id,
    source,
    `person-${key}`,
    name,
    1,
    0,
    1,
  );
  identifiers.forEach((x, i) =>
    db.prepare('INSERT INTO contact_card_identifiers VALUES(?,?,?,?,?)').run(key, i, x.kind, x.value, 1),
  );
  // The projection also records each identity (canonical-contact-dedup); people
  // lookup reads those, so the fixture writes what a real import would.
  const identity =
    db.prepare(`INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,search_key,first_seen_at,updated_at)
  VALUES(?,?,?,?,'card',?,1,1)`);
  identity.run('card', key, `person-${key}`, name, searchKeyFor({ kind: 'card', value: key }, name));
  for (const x of identifiers) identity.run(x.kind, x.value, `person-${key}`, name, searchKeyFor(x, name));
  return `person-${key}`;
}

describe('findPeople', () => {
  it('matches a formatted phone and an email in their stored forms', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      const anna = card(db, 'Anna Silva', [
        { kind: 'email', value: 'anna@example.com' },
        { kind: 'phone', value: '+15085551234' },
      ]);
      card(db, 'Bob Stone', [{ kind: 'email', value: 'bob@example.com' }]);
      expect(findPeople(db, '(508) 555-1234', 'US').candidates.map((c) => c.contactId)).toEqual([anna]);
      expect(findPeople(db, 'Anna@Example.com', 'US').candidates.map((c) => c.contactId)).toEqual([anna]);
      expect(findPeople(db, 'nobody@example.com', 'US')).toEqual({
        candidates: [],
        truncated: false,
        contactsConnected: true,
      });
    } finally {
      db.close();
    }
  });
  it('returns every Contact a name matches and never picks one', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      card(db, 'Ana Costa', [{ kind: 'email', value: 'a1@example.com' }]);
      card(db, 'Ana Lima', [{ kind: 'email', value: 'a2@example.com' }], 'google-contacts', 'me@gmail.com');
      const out = findPeople(db, 'Ana', 'US');
      expect(out.candidates.map((c) => c.name).sort()).toEqual(['Ana Costa', 'Ana Lima']);
      expect(out.candidates[0]).toMatchObject({ identifierCount: 1 });
      for (let i = 0; i < 3; i++) card(db, `Ana ${i}`, []);
      expect(findPeople(db, 'Ana', 'US', 3)).toMatchObject({ truncated: true });
      expect(findPeople(db, 'Ana', 'US', 3).candidates).toHaveLength(3);
    } finally {
      db.close();
    }
  });
  it('says when no Contacts source is connected, and hides a card whose account is deleting', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      expect(findPeople(db, 'Ana', 'US')).toEqual({ candidates: [], truncated: false, contactsConnected: false });
      card(db, 'Ana Costa', [{ kind: 'email', value: 'a1@example.com' }]);
      db.prepare("UPDATE source_connections SET phase='deleting'").run();
      expect(findPeople(db, 'Ana', 'US')).toEqual({ candidates: [], truncated: false, contactsConnected: false });
    } finally {
      db.close();
    }
  });
});

it('folds accents both ways', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    card(db, 'José Costa', [{ kind: 'email', value: 'jose@example.com' }]);
    expect(findPeople(db, 'Jose', 'US').candidates).toHaveLength(1);
    expect(findPeople(db, 'JOSÉ', 'US').candidates).toHaveLength(1);
    expect(foldTokens('Zé Ninguém')).toEqual(['ze', 'ninguem']);
  } finally {
    db.close();
  }
});

describe('resolvePeople', () => {
  let db: Db;
  beforeEach(async () => {
    db = open(':memory:');
    await stepContactProjection(db, 'US');
  });
  afterEach(() => db.close());
  const drain = async () => {
    for (
      let i = 0;
      i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
  };
  const cardOf = (key: string, name: string, ids: { kind: 'email' | 'phone'; value: string }[], revision = 1) =>
    seedRecord(db, 'apple-contacts', key, {
      revision,
      edit: (p) => {
        if (p.source === 'apple-contacts') {
          p.displayName = name;
          p.identifiers = ids.map((x) => ({ kind: x.kind, label: 'work', value: x.value, normalizedValue: x.value }));
        }
      },
    });
  const mailFrom = (key: string, from: string, name: string | null, accountKey = 'gmail', to: string[] = []) =>
    seedRecord(db, 'gmail', key, {
      accountKey,
      edit: (p) => {
        if (p.source === 'gmail')
          p.participants = [
            { role: 'sender', kind: 'email', value: from, ...(name ? { name } : {}) },
            ...to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
          ];
      },
    });
  const contactOf = (value: string) =>
    db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
  const names = (text: string, limit = 8) => resolvePeople(db, text, 'US', { limit }).people.map((p) => p.name);

  it('shows one person once, whichever way they are typed', async () => {
    cardOf('ana', 'Ana Costa', [
      { kind: 'email', value: 'ana@work.com' },
      { kind: 'phone', value: '+14155551234' },
    ]);
    mailFrom('m1', 'ana@work.com', 'Ana Costa');
    await drain();
    for (const text of ['ana cos', 'Cos ANA', 'ana@wo', '(415) 555-12', '5551234', '415 555 1234', 'ana@work.com'])
      expect(names(text), text).toEqual(['Ana Costa']);
    expect(resolvePeople(db, 'ana@work.com', 'US', { limit: 8 }).people[0]).toMatchObject({
      tier: 0,
      matched: { kind: 'email', value: 'ana@work.com' },
    });
    expect(resolvePeople(db, 'ana@wo', 'US', { limit: 8 }).people[0]).toMatchObject({
      tier: 1,
      matched: { kind: 'email', value: 'ana@work.com' },
    });
    expect(resolvePeople(db, '(415) 555-12', 'US', { limit: 8 }).people[0]).toMatchObject({
      matched: { kind: 'phone', value: '+14155551234' },
    });
    expect(resolvePeople(db, 'ana cos', 'US', { limit: 8 }).people[0]).toMatchObject({ matched: null });
    expect(names('ana@work.co')).toEqual(['Ana Costa']);
    expect(names('ana@other.com')).toEqual([]);
  });

  it('names no one from text longer than any name, and repeats count once', async () => {
    cardOf('ana', 'Ana Costa', [{ kind: 'email', value: 'ana@work.com' }]);
    await drain();
    expect(names(Array(RESOLVER_MAX_WORDS).fill('ana').join(' '))).toEqual(['Ana Costa']);
    expect(names(['ana', 'costa', ...Array.from({ length: RESOLVER_MAX_WORDS }, (_, i) => `w${i}`)].join(' '))).toEqual(
      [],
    );
    // 600 words once exceeded SQLite's compound-select limit.
    expect(() => names(Array.from({ length: 600 }, (_, i) => `word${i}`).join(' '))).not.toThrow();
  });

  it('falls back to digits for a valid full number nobody holds', async () => {
    cardOf('uk', 'Priya Shah', [{ kind: 'phone', value: '+442079460018' }]);
    await drain();
    // Read in the US region, (207) 946-0018 is a valid US number nobody holds;
    // its digits still sit inside Priya's national number 02079460018.
    expect(resolvePeople(db, '(207) 946-0018', 'US', { limit: 8 }).people).toEqual([
      expect.objectContaining({ name: 'Priya Shah', tier: 1, matched: { kind: 'phone', value: '+442079460018' } }),
    ]);
  });

  it('says a handle matched when it was not the name', async () => {
    seedRecord(db, 'imessage', 'h', {
      edit: (p) => {
        if (p.source !== 'imessage') return;
        const handle = { handle: 'ana.costa.chat', kind: 'handle' as const, value: 'ana.costa.chat' };
        p.chat = { ...p.chat, identifier: 'ana.costa.chat', members: [handle] };
        p.participants = [
          { role: 'sender', self: false, handle },
          { role: 'to', self: true, handle: null },
        ];
      },
    });
    await drain();
    const [ana] = resolvePeople(db, 'ana.costa.ch', 'US', { limit: 8 }).people;
    expect(ana?.matched).toEqual({ kind: 'handle', value: expect.stringContaining('ana.costa.chat') });
  });

  it('lists two people who share a first name, each once', async () => {
    cardOf('a1', 'Ana Costa', [{ kind: 'email', value: 'a1@example.test' }]);
    cardOf('a2', 'Ana Lima', [{ kind: 'email', value: 'a2@example.test' }]);
    mailFrom('m1', 'a1@example.test', 'Ana Costa');
    await drain();
    expect(names('ana').sort()).toEqual(['Ana Costa', 'Ana Lima']);
  });

  it('finds an observed-only sender label as an unapproved suggestion without making it an official alias', async () => {
    mailFrom('observed-one', 'one@example.test', 'Mira Vale');
    mailFrom('observed-two', 'two@example.test', 'Mira Vale');
    await drain();
    const matched = resolvePeople(db, 'Mira Vale', 'US', { limit: 8 }).people;
    expect(matched).toHaveLength(2);
    expect(matched.map((person) => person.name).sort()).toEqual(['one@example.test', 'two@example.test']);
    expect(matched.map((person) => person.matchedUnapprovedName)).toEqual(['Mira Vale', 'Mira Vale']);
    expect(matched.every((person) => person.matched === null)).toBe(true);
    const ids = matched.map((person) => person.contactId);
    expect(new Set(ids).size).toBe(2);
    db.prepare('DELETE FROM contact_name_suggestions').run();
    expect(resolvePeople(db, 'Mira Vale', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, 'one@example.test', 'US', { limit: 8 }).people[0]?.contactId).toBe(ids[0]);
  });

  it('withdraws an old card name immediately on revision while keeping the identifier searchable', async () => {
    const address = 'lena@somewhere.test';
    const ids = [{ kind: 'email' as const, value: address }];
    cardOf('renamed', 'Lena Former', ids);
    mailFrom('renamed-mail', address, null);
    await drain();
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toMatchObject([{ tier: 1 }]);

    cardOf('renamed', 'Lena Current', ids, 2);
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, address, 'US', { limit: 8 }).people).toMatchObject([{ tier: 0, name: address }]);
    expect(resolvePeople(db, 'lena', 'US', { limit: 8 }).people).toMatchObject([
      { tier: 1, matched: { kind: 'email', value: address } },
    ]);
    await drain();
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, 'Current', 'US', { limit: 8 }).people).toMatchObject([{ tier: 1 }]);
  });

  it('withdraws a deleted card name despite a surviving message for its identity', async () => {
    const address = 'nora@somewhere.test';
    const held = cardOf('deleted', 'Nora Vanished', [{ kind: 'email', value: address }]);
    mailFrom('deleted-mail', address, null);
    await drain();
    expect(resolvePeople(db, 'Vanished', 'US', { limit: 8 }).people).toMatchObject([{ tier: 1 }]);

    putSourceRecord(db, { ...held, revision: 2, state: 'deleted' });
    expect(resolvePeople(db, 'Vanished', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, address, 'US', { limit: 8 }).people).toMatchObject([{ tier: 0, name: address }]);
    expect(resolvePeople(db, 'nora', 'US', { limit: 8 }).people).toMatchObject([
      { tier: 1, matched: { kind: 'email', value: address } },
    ]);
    await drain();
    expect(resolvePeople(db, 'Vanished', 'US', { limit: 8 }).people).toEqual([]);
  });

  it('does not recover a withdrawn card name through the unfilled-key fallback or pending verification', async () => {
    const address = 'mari@somewhere.test';
    const ids = [{ kind: 'email' as const, value: address }];
    cardOf('fallback-renamed', 'Mari Former', ids);
    mailFrom('fallback-mail', address, null);
    await drain();
    db.prepare('UPDATE contact_identities SET search_key=NULL').run();
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toMatchObject([{ tier: 2 }]);

    cardOf('fallback-renamed', 'Mari Current', ids, 2);
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toEqual([]);
    await drain();
    db.prepare('UPDATE contact_identities SET search_key=NULL').run();
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, 'Current', 'US', { limit: 8 }).people).toMatchObject([{ tier: 2 }]);
    db.prepare('UPDATE contact_recognition_state SET complete=0 WHERE id=1').run();
    expect(resolvePeople(db, 'Current', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, address, 'US', { limit: 8 }).people).toMatchObject([{ tier: 0 }]);
  });

  it('does not use a stale title as a fallback when a replacement card is nameless', async () => {
    const address = 'uma@somewhere.test';
    const ids = [{ kind: 'email' as const, value: address }];
    cardOf('nameless-revision', 'Uma Former', ids);
    mailFrom('nameless-mail', address, null);
    await drain();
    db.prepare('UPDATE contact_identities SET search_key=NULL').run();
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toMatchObject([{ tier: 2 }]);

    const revised = cardOf('nameless-revision', '', ids, 2);
    // The new card is visible, but clustering has not yet repaired the stored Contact title.
    db.prepare(
      "UPDATE contact_source_cards SET projected_name='(unnamed card)',source_revision=2 WHERE record_id=?",
    ).run(revised.id);
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toEqual([]);
    expect(resolvePeople(db, address, 'US', { limit: 8 }).people).toMatchObject([{ tier: 0, name: address }]);
  });

  it('treats a former card label retained by a live message only as an unapproved suggestion', async () => {
    const address = 'zara@somewhere.test';
    const held = cardOf('suggested-after-delete', 'Zara Former', [{ kind: 'email', value: address }]);
    mailFrom('suggested-mail', address, 'Zara Former');
    await drain();
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toMatchObject([{ tier: 1 }]);

    putSourceRecord(db, { ...held, revision: 2, state: 'deleted' });
    expect(resolvePeople(db, 'Former', 'US', { limit: 8 }).people).toMatchObject([
      { tier: 3, name: address, matched: null, matchedUnapprovedName: 'Zara Former' },
    ]);
  });

  it('labels an identifier-word match as an identifier even when an observed label contains that word', async () => {
    mailFrom('observed-localpart', 'mira@example.test', 'Mira Vale');
    await drain();
    expect(resolvePeople(db, 'mira', 'US', { limit: 8 }).people[0]).toMatchObject({
      name: 'mira@example.test',
      tier: 1,
      matched: { kind: 'email', value: 'mira@example.test' },
    });
  });

  it('retains folded non-ASCII identifier words through the fast identifier prefilter', async () => {
    mailFrom('unicode-localpart', 'josé@example.test', null);
    await drain();
    expect(resolvePeople(db, 'jose', 'US', { limit: 8 }).people).toMatchObject([
      { tier: 1, matched: { kind: 'email', value: 'josé@example.test' } },
    ]);
  });

  it("never lists the user's own address, and hides a Contact whose account is being deleted", async () => {
    mailFrom('mine', 'me@gmail.com', null, 'me@gmail.com', ['bob@example.test']);
    const gone = mailFrom('gone', 'carol@example.test', 'Carol Diaz', 'other@gmail.com');
    await drain();
    expect(names('me@gmail.com')).toEqual([]);
    expect(names('bob@ex')).toEqual(['bob@example.test']);
    expect(names('carol')).toEqual(['carol@example.test']);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(gone.account_id);
    expect(names('carol')).toEqual([]);
  });

  it('names a live identity as the match while another address of the Contact is being deleted', async () => {
    const going = mailFrom('d1', 'dana@aaa.test', 'Dana Reyes', 'gmail-old');
    mailFrom('d2', 'dana@zzz.test', 'Dana Reyes', 'gmail-new');
    await drain();
    mergeContacts(db, contactOf('dana@aaa.test'), contactOf('dana@zzz.test'), Date.now());
    expect(contactOf('dana@aaa.test')).toBe(contactOf('dana@zzz.test'));
    expect(resolvePeople(db, 'dana@', 'US', { limit: 8 }).people[0]?.matched).toEqual({
      kind: 'email',
      value: 'dana@aaa.test',
    });
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(going.account_id);
    expect(resolvePeople(db, 'dana@', 'US', { limit: 8 }).people[0]?.matched).toEqual({
      kind: 'email',
      value: 'dana@zzz.test',
    });
  });

  it('applies a split on the next call', async () => {
    cardOf('bob', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]);
    mailFrom('m1', 'bob@home.test', 'Bob Smith');
    await drain();
    const bob = mergeContacts(db, contactOf('bob@work.test'), contactOf('bob@home.test'), Date.now());
    expect(contactOf('bob@home.test')).toBe(bob);
    expect(resolvePeople(db, 'bob@home', 'US', { limit: 8 }).people.map((p) => p.contactId)).toEqual([bob]);
    splitContactIdentity(db, bob, { kind: 'email', value: 'bob@home.test' }, Date.now());
    const home = contactOf('bob@home.test');
    expect(home).not.toBe(bob);
    expect(resolvePeople(db, 'bob@home', 'US', { limit: 8 }).people.map((p) => p.contactId)).toEqual([home]);
  });

  it('ranks in two stages: at most 50 Contacts reach the costly reads, and a bulk sender is listed after the people', async () => {
    for (let i = 0; i < 60; i++) mailFrom(`p${i}`, `tessa${i}@example.test`, `Tessa Person${i}`);
    // One newsletter, a new address per issue: each address alone looks like a
    // person, the Contact as a whole is a bulk sender.
    for (let i = 0; i < 25; i++) mailFrom(`n${i}`, `issue${i}@news.test`, 'Acme Newsletter');
    cardOf('adams', 'Acme Adams', [{ kind: 'email', value: 'adams@acme.test' }]);
    await drain();
    let newsletter = contactOf('issue0@news.test');
    for (let i = 1; i < 25; i++)
      newsletter = mergeContacts(db, newsletter, contactOf(`issue${i}@news.test`), Date.now());
    const seen: number[] = [];
    const stats: typeof currentSourceContactStats = (d, now, ids) => {
      seen.push(ids?.length ?? 0);
      return currentSourceContactStats(d, now, ids);
    };
    const out = resolvePeople(db, 'te', 'US', { limit: 8, stats });
    expect(out.people).toHaveLength(8);
    expect(out.truncated).toBe(true);
    expect(Math.max(...seen)).toBeLessThanOrEqual(RESOLVER_CANDIDATES);
    const acme = resolvePeople(db, 'acme', 'US', { limit: 8 }).people;
    expect(acme.map((p) => [p.name, p.kind])).toEqual([
      ['Acme Adams', 'person'],
      ['issue0@news.test', 'service'],
    ]);
  });

  it('keeps a verified card name Known while ordinary search-key repair remains incomplete', async () => {
    cardOf('ana', 'Ana Costa', [{ kind: 'email', value: 'ana@work.com' }]);
    await drain();
    expect(contactRecognitionOf(db, [contactOf('ana@work.com')]).get(contactOf('ana@work.com'))).toMatchObject({
      status: 'known',
      nameKnown: true,
    });
    db.prepare('UPDATE contact_identities SET search_key=NULL').run();
    expect(contactRecognitionOf(db, [contactOf('ana@work.com')]).get(contactOf('ana@work.com'))).toMatchObject({
      status: 'known',
      nameKnown: true,
      incomplete: true,
    });
    expect(resolvePeople(db, 'costa', 'US', { limit: 8 }).people).toMatchObject([
      { name: 'Ana Costa', tier: 2, matched: null },
    ]);
  });
});
