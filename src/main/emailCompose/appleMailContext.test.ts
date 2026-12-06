import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db';
import { emailAccountFacts } from '../../db/email-compose/accounts';
import { activeAppleMailStore } from '../../db/email-compose/appleStoreFacts';
import { appleMailRoleMailboxKeys } from '../../db/apple/appleMailMailboxRole';
import { listEnvelopeMailboxUrls } from '../../db/apple/appleMailEnvelopeCatalog';
import { mailStoreBinding } from '../../connectors/apple-mail/source-reader';
import type { MailAutomationCommand } from '../../connectors/apple-mail/mail-automation';
import { createAppleMailContext } from './appleMailContext';

vi.mock('../../db/email-compose/accounts', () => ({ emailAccountFacts: vi.fn() }));
vi.mock('../../db/email-compose/appleStoreFacts', () => ({ activeAppleMailStore: vi.fn() }));
vi.mock('../../db/apple/appleMailMailboxRole', () => ({ appleMailRoleMailboxKeys: vi.fn() }));
vi.mock('../../db/apple/appleMailEnvelopeCatalog', () => ({ listEnvelopeMailboxUrls: vi.fn() }));
vi.mock('../../connectors/apple-mail/source-reader', () => ({ mailStoreBinding: vi.fn() }));

const facts = {
  provider: 'apple-mail' as const,
  accountId: 'brief-account',
  generation: 4,
  address: 'me@example.test',
  ownAddresses: ['me@example.test'],
  key: 'authority',
  nativeAccountId: 'authority',
  storeEpoch: 'stored-uuid',
  microsoft: null,
};
const store = { path: '/owned/Envelope Index', device: '4', inode: '5' };

beforeEach(() => {
  vi.mocked(emailAccountFacts).mockReturnValue(facts);
  vi.mocked(activeAppleMailStore).mockReturnValue(store);
  vi.mocked(mailStoreBinding).mockReturnValue(store);
  vi.mocked(appleMailRoleMailboxKeys).mockImplementation((_db, role) =>
    role === 'drafts' ? ['imap://authority/Drafts'] : ['imap://authority/Sent%20Messages'],
  );
  vi.mocked(listEnvelopeMailboxUrls).mockReturnValue([
    'imap://authority/Drafts',
    'imap://authority/Deleted%20Messages',
  ]);
});

describe('Apple Mail production account context', () => {
  it('binds exact persisted store, Mail special-role paths and sender before compose', async () => {
    const runMailCommand = vi.fn(async (_command: MailAutomationCommand) => ({
      kind: 'crosswalk' as const,
      nativeAccountId: 'authority',
      mailboxes: [
        { path: ['Drafts'], name: 'Drafts' },
        { path: ['Deleted Messages'], name: 'Deleted Messages' },
      ],
      emailAddresses: ['me@example.test'],
      rolePaths: { drafts: [['Drafts']], trash: [['Deleted Messages']] },
    }));
    const context = createAppleMailContext({
      db: () => ({}) as Db,
      indexPath: store.path,
      automation: { runMailCommand },
      now: () => 1,
    });
    expect(await context.resolveAccount('brief-account', 4, new AbortController().signal)).toEqual({
      accountId: 'brief-account',
      nativeAccountId: 'authority',
      storeEpoch: '4:5',
      draftsMailboxId: 'imap://authority/Drafts',
      trashMailboxId: 'imap://authority/Deleted%20Messages',
    });
    expect(runMailCommand).toHaveBeenCalledTimes(1);
    expect(runMailCommand.mock.calls[0]?.[0]).toMatchObject({ kind: 'probe-crosswalk' });
  });

  it('fails closed on ambiguous role or replaced source index', async () => {
    const automation = {
      runMailCommand: async () => ({
        kind: 'crosswalk' as const,
        nativeAccountId: 'authority',
        mailboxes: [{ path: ['Drafts'], name: 'Drafts' }],
        emailAddresses: ['me@example.test'],
        rolePaths: { drafts: [['Drafts']], trash: [] },
      }),
    };
    const context = createAppleMailContext({ db: () => ({}) as Db, indexPath: store.path, automation, now: () => 1 });
    expect(await context.resolveAccount('brief-account', 4, new AbortController().signal)).toBeNull();
    vi.mocked(mailStoreBinding).mockReturnValue({ ...store, inode: '6' });
    expect(await context.resolveAccount('brief-account', 4, new AbortController().signal)).toBeNull();
  });
});
