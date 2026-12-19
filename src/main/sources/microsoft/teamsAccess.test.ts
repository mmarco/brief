import { expect, it, vi } from 'vitest';
import { open } from '../../../db';
import { TeamsStore } from '../../../db/teams/store';
import { setTeamsImportChoice } from '../../../db/teams/teamsImportSettings';
import { connectTeamsAccount } from '../../../db/teams/teamsSourceAccounts';
import { teamsBrowserCapability } from './teamsAccess';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const accountKey = `${tenant}:ada@example.org`;

function fixture() {
  const db = open(':memory:');
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(accountKey, 'ada@example.org', tenant);
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
  connectTeamsAccount(db, accountKey);
  const store = new TeamsStore(db, accountKey);
  const row = {
    conversation: 'c',
    body: 'Held text',
    id: 'm',
    revision: 7,
    author: 'self',
    own: true,
    sentAt: 10,
    parent: null,
    deleted: false,
    mentions: [],
    files: [],
    reactions: [],
  };
  store.commit({
    accountKey,
    stream: 'direct:c',
    previous: null,
    next: '1',
    conversations: [{ id: 'c', kind: 'direct', name: 'Ada' }],
    messages: [row, { ...row, id: 'other' }],
  });
  setTeamsImportChoice(db, accountKey, 'c', true);
  return { db, store };
}

// A message with a pending (in flight or uncertain) edit, delete or reaction has no grant: the held read reports it
// pending, and authorize refuses a second change of it.
it('reports no grant for a message with a pending change attempt', () => {
  const { db, store } = fixture();
  try {
    const capability = teamsBrowserCapability(() => db, { state: () => 'connected', withAccountPage: vi.fn() });
    const shown = [
      { id: 'm', revision: 7 },
      { id: 'other', revision: 7 },
    ];
    expect(capability.permissions?.(accountKey, 'c', null, shown)?.owned.map((g) => g.id)).toEqual(['m', 'other']);
    store.begin(
      'uncertain-edit',
      'edit',
      'a'.repeat(64),
      1,
      JSON.stringify({
        version: 1,
        digest: 'a'.repeat(64),
        kind: 'edit',
        conversation: 'c',
        message: 'm',
        revision: 7,
      }),
    );
    expect(capability.permissions?.(accountKey, 'c', null, shown)).toEqual({
      send: true,
      owned: [{ id: 'other', revision: 7, edit: true, delete: true }],
      pending: ['m'],
    });
    const remove = { kind: 'delete' as const, conversation: 'c', message: 'm', revision: 7, confirmed: true as const };
    expect(capability.authorize(accountKey, remove)).toBe(false);
    expect(capability.authorize(accountKey, { ...remove, message: 'other' })).toBe(true);
  } finally {
    db.close();
  }
});
