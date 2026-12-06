import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { open } from '../../src/db';
import { publishImportedGroupSnapshot } from '../../src/db/contacts/contactImportedGroups';
import { contactProjectionStatus, stepContactProjection } from '../../src/db/contacts/contactProjection';
import { seedRecord } from '../../src/db/rag/testing';
import { getSourceConnection, setSourceEnabled } from '../../src/db/source/sourceAccounts';

// This script runs only for the stopped, owned profile passed by the Electron spec.
const [profile, phase] = process.argv.slice(2);
if (!profile || (phase !== 'seed' && phase !== 'refresh')) throw Error('Missing favorite fixture arguments');
const root = dirname(profile);
const inTemp = relative(realpathSync(tmpdir()), root);
if (!inTemp.startsWith('brief-e2e-owned-') || isAbsolute(inTemp) || realpathSync(profile) !== profile)
  throw Error('A physical owned test profile is required');
const owner = JSON.parse(readFileSync(join(root, '.brief-test-owner.json'), 'utf8')) as {
  profileDir?: string;
  root?: string;
};
if (owner.profileDir !== profile || owner.root !== root) throw Error('Test profile ownership changed');

const db = open(join(profile, 'brief.db'));
try {
  const card = seedRecord(db, 'google-contacts', 'starred-card');
  if (phase === 'seed') setSourceEnabled(db, card.account_id, true);
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (contactProjectionStatus(db).pending === 0) break;
  }
  const accountKey = db.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(card.account_id);
  const connection = getSourceConnection(db, card.account_id);
  if (typeof accountKey !== 'string' || !connection) throw Error('Missing Google Contacts fixture account');
  if (
    !publishImportedGroupSnapshot(db, {
      source: 'google-contacts',
      accountId: card.account_id,
      accountKey,
      generation: String(connection.generation),
      complete: true,
      groups: [
        {
          nativeGroupId: 'contactGroups/starred',
          name: phase === 'seed' ? 'Starred' : 'Starred (refreshed)',
          nativeMemberCardKeys: [card.native_key],
          memberTotal: 1,
          membersComplete: true,
          isFavorite: true,
        },
      ],
    })
  ) {
    throw Error('Google Contacts snapshot was refused');
  }
} finally {
  db.close();
}
