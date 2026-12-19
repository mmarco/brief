import { connectTeamsAccount } from '../../../db/teams/teamsSourceAccounts';
import { it, vi, expect, afterEach } from 'vitest';
import { open, type Db } from '../../../db';
import { TeamsStore } from '../../../db/teams/store';
import { createTeamsIpc } from '../../ipc/teams';
import type { TeamsMediaPort } from './teamsMedia';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const account = tenant + ':alex@example.org';
let db: Db;
function fixture() {
  db = open(':memory:');
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(account, 'alex@example.org', tenant);
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
  connectTeamsAccount(db, account);
  const store = new TeamsStore(db, account);
  store.commit({
    accountKey: account,
    stream: 'c',
    next: '1',
    previous: null,
    conversations: [{ id: 'c', kind: 'direct', name: 'Ada' }],
    messages: [
      {
        id: 'm',
        conversation: 'c',
        author: 'a',
        body: 'Plan',
        revision: 1,
        parent: null,
        sentAt: 1,
        deleted: false,
        mentions: [],
        files: [
          { id: 'image', name: 'a.png' },
          { id: 'pdf', name: 'a.pdf' },
        ],
        reactions: [],
      },
    ],
  });
  const dispatch = vi.fn(async () => 'confirmed' as const);
  const upload = vi.fn(async () => ({ id: 'provider-file', name: 'report.pdf', digest: 'a'.repeat(64) }));
  const preview = vi.fn(async () => ({ mimeType: 'image/png', open: async () => null }));
  const port = {
    accountKey: account,
    current: () => true,
    identity: async () => ({
      url: 'https://teams.cloud.microsoft/',
      tenant,
      address: 'alex@example.org',
      guest: false,
    }),
    now: () => 5,
    inspect: async () => ({
      kind: 'direct' as const,
      allowed: true,
      conversation: 'c',
      root: null,
      message: null,
      revision: null,
      own: true,
      recipients: [],
      body: '',
      mentions: [],
      files: ['provider-file'],
    }),
    dispatch,
  };
  const media: TeamsMediaPort = {
    select: async () => [{ id: 'selected', name: 'report.pdf', digest: 'a'.repeat(64) }],
    confirmUpload: async () => true,
    verify: async () => true,
    upload,
    preview,
  };
  const ipc = () =>
    createTeamsIpc({
      db: () => db,
      mediaAuthority: () => ({ owner: { window: 1, frame: '1:1' }, alive: () => true }),
      contentMedia: { previewTeams: async () => null, release: () => {} },
      capability: {
        authorize: () => true,
        port: () => port,
        media,
        permissions: () => ({
          send: true,
          files: true,
          previewFiles: ['image', 'pdf'].map((fileId) => ({ message: 'm', fileId })),
          owned: [],
        }),
      },
    });
  return { ipc, dispatch, upload, preview, media, store };
}
afterEach(() => db.close());
it('binds previews to held message files and rechecks access before granting', async () => {
  const { ipc, preview } = fixture();
  for (const id of ['image', 'pdf']) await ipc().previewTeamsFile(null as never, account, 'c', 'm', id);
  await expect(ipc().previewTeamsFile(null as never, account, 'c', 'm', 'other')).rejects.toThrow();
  db.exec(
    `UPDATE teams_messages SET payload=json_set(payload,'$.message.files',json('[{"id":"denied","name":"denied.pdf"}]'))`,
  );
  await expect(ipc().previewTeamsFile(null as never, account, 'c', 'm', 'denied')).rejects.toThrow();
  db.exec('UPDATE teams_conversations SET accessible=0');
  await expect(ipc().previewTeamsFile(null as never, account, 'c', 'm', 'pdf')).rejects.toThrow();
  expect(preview).toHaveBeenCalledTimes(2);
});
it('discloses upload separately, never sends on upload and does not repeat a confirmed transfer', async () => {
  const { ipc, upload, dispatch, media } = fixture();
  media.confirmUpload = async () => false;
  expect(await ipc().pickTeamsFiles(null, account, 'c', null)).toEqual([]);
  expect(upload).not.toHaveBeenCalled();
  media.confirmUpload = async () => true;
  const files = await ipc().pickTeamsFiles(null, account, 'c', null);
  expect(files).toEqual([{ id: 'provider-file', name: 'report.pdf' }]);
  expect(await ipc().pickTeamsFiles(null, account, 'c', null)).toEqual(files);
  expect(upload).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
  const action = {
    kind: 'send' as const,
    conversation: 'c',
    root: null,
    body: '',
    files: ['provider-file'],
    mentions: [],
  };
  expect(
    await ipc().teamsAction(null, {
      accountKey: account,
      attempt: 'send',
      draft: { generation: 0, version: 0 },
      action,
    }),
  ).toBe('confirmed');
  expect(dispatch).toHaveBeenCalledOnce();
});
it('refuses a wrong destination and blocks a second upload after interruption', async () => {
  const { ipc, upload, media, store } = fixture();
  media.verify = async () => false;
  await expect(ipc().pickTeamsFiles(null, account, 'c', null)).rejects.toThrow();
  expect(upload).not.toHaveBeenCalled();
  media.verify = async () => true;
  upload.mockRejectedValueOnce(Error('lost'));
  await expect(ipc().pickTeamsFiles(null, account, 'c', null)).rejects.toThrow('teams-upload-uncertain');
  expect(store.pending()).toHaveLength(1);
  await expect(ipc().pickTeamsFiles(null, account, 'c', null)).rejects.toThrow('teams-upload-uncertain');
  expect(upload).toHaveBeenCalledOnce();
});
