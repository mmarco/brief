import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { hasPrivateFileAccess } from '../../../tests/helpers/fileAccess';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db/index';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { createEmailDraft, saveEmailDraft } from '../../db/email-compose/drafts';
import { listEmailFiles, listReusableEmailFiles, removeEmailFile } from '../../db/email-compose/files';
import { createComposeFileStore, type ComposeFileOwner } from './files';
import { recordProviderRevision } from '../../db/email-compose/revisions';
import { authorizeEmailAttempt, consumeEmailAuthorization, recordEmailOutcome } from '../../db/email-compose/attempts';

let directory: string, db: Db, owner: ComposeFileOwner;
let store: ReturnType<typeof createComposeFileStore>;
beforeEach(async () => {
  directory = await mkdtemp(join(await realpath(tmpdir()), 'brief-email-files-Ω & '));
  db = open(':memory:');
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    provider: 'gmail',
    accountId: active.account.id,
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    now: 1,
  });
  owner = { accountId: draft.accountId, generation: draft.generation, draftId: draft.id, revision: 1 };
  store = createComposeFileStore({ db: () => db, root: join(directory, 'private'), now: () => 2 });
});
afterEach(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
async function selected(name = 'file.txt', body = 'first') {
  const path = join(directory, name);
  await writeFile(path, body);
  return path;
}
it('stages private copies with distinct IDs and shared safe filenames', async () => {
  const path = await selected(process.platform === 'win32' ? 'report_one.txt' : 'report:one.txt');
  const staged = await store.stageComposeFiles(owner, [path, path]);
  expect(staged).toHaveLength(2);
  expect(staged[0]!.attachmentId).not.toBe(staged[1]!.attachmentId);
  const resolved = await store.resolveComposeFiles(
    owner,
    staged.map((f) => f.attachmentId),
  );
  expect(resolved.map((f) => f.name)).toEqual(['report_one.txt', 'report_one.txt']);
  expect(resolved[0]!.path).not.toBe(resolved[1]!.path);
  await assertPrivateCopy(resolved[0]!.path);
  await writeFile(path, 'changed original');
  await rm(path);
  expect(await readFile(resolved[0]!.path, 'utf8')).toBe('first');
  expect(JSON.stringify(staged)).not.toContain(directory);
});
it('stages actual provider bytes unselected and releases new batch files after a later failure', async () => {
  const local = await store.stageComposeFiles(owner, [await selected('local.txt', 'local')]);
  const providerPath = await selected('provider.txt', 'provider');
  const observed = await store.stageComposeFiles(owner, [providerPath], {
    origin: 'provider',
    selected: false,
    mimeTypes: ['text/plain'],
  });
  expect(listEmailFiles(db, owner.draftId).map((file) => file.id)).toEqual([local[0]!.attachmentId]);
  const key = { name: 'provider.txt', size: 8, sha256: createHash('sha256').update('provider').digest('hex') };
  expect(listReusableEmailFiles(db, owner, key).map((file) => file.id)).toEqual([observed[0]!.attachmentId]);
  const [verified] = await store.resolveComposeFiles(owner, [observed[0]!.attachmentId]);
  expect(await readFile(verified!.path, 'utf8')).toBe('provider');
  const broken = join(directory, 'bad-link.txt');
  if (process.platform !== 'win32') await symlink(providerPath, broken);
  // Windows exercises the same rollback with a missing second input; file-link refusal has its own privilege-aware test.
  await expect(
    store.stageComposeFiles(owner, [await selected('new.txt', 'temporary'), broken], {
      origin: 'provider',
      selected: false,
      mimeTypes: ['text/plain', 'text/plain'],
    }),
  ).rejects.toThrow();
  expect(
    db.prepare("SELECT count(*) AS n FROM email_compose_files WHERE draft_id=? AND state='ready'").get(owner.draftId),
  ).toEqual({ n: 2 });
  const folder = join(directory, 'private', createHash('sha256').update(owner.accountId).digest('hex'), owner.draftId);
  expect(await readdir(folder)).toHaveLength(2);
  expect(await readFile(verified!.path, 'utf8')).toBe('provider');
});
it('stages a provider observation after the local text moved on, and only as an unselected provider file', async () => {
  // A save through Gmail's page takes seconds; the user types meanwhile, so the draft's local revision moves on before
  // the save reads its own draft back (add-browser-session-sources task 17.1).
  const typed = saveEmailDraft(db, owner.draftId, 1, { to: '', cc: '', bcc: '', subject: '', markdown: 'more' }, 3);
  expect(typed.kind).toBe('saved');
  const providerPath = await selected('provider.txt', 'provider');
  const options = { origin: 'provider' as const, selected: false, mimeTypes: ['text/plain'] };
  // The local revision still fences what the user picks and every plain owner.
  await expect(store.stageComposeFiles(owner, [providerPath], options)).rejects.toThrow('email-compose-stale-draft');
  const observation: ComposeFileOwner = { ...owner, observation: true };
  const observed = await store.stageComposeFiles(observation, [providerPath], options);
  const [verified] = await store.resolveComposeFiles(observation, [observed[0]!.attachmentId]);
  expect(await readFile(verified!.path, 'utf8')).toBe('provider');
  expect(listEmailFiles(db, owner.draftId)).toEqual([]);
  // An observation never stages a selected file, and never one of a revision newer than the draft.
  await expect(store.stageComposeFiles(observation, [await selected('local.txt', 'local')])).rejects.toThrow();
  await expect(store.stageComposeFiles({ ...observation, revision: 3 }, [providerPath], options)).rejects.toThrow(
    'email-compose-stale-draft',
  );
});
it('rejects linked directories, traversal and another account', async () => {
  const path = await selected();
  await expect(store.resolveComposeFiles({ ...owner, draftId: '../escape' }, [])).rejects.toThrow();
  const other = activateAccount(db, 'gmail', 'other@example.test', null, 'unavailable');
  await expect(store.stageComposeFiles({ ...owner, accountId: other.account.id }, [path])).rejects.toThrow(
    'email-compose-file-owner',
  );
  await mkdir(join(directory, 'real'));
  await symlink(join(directory, 'real'), join(directory, 'private'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(store.stageComposeFiles(owner, [path])).rejects.toThrow('unsafe-file-symlink');
});
it('refuses oversized sets and missing forwarded copies before returning provider paths', async () => {
  const path = await selected();
  await truncate(path, 25 * 1024 * 1024 + 1);
  await expect(store.stageComposeFiles(owner, [path])).rejects.toThrow('email-compose-file-limit');
  await expect(store.resolveComposeFiles(owner, ['missing-forwarded-id'])).rejects.toThrow(
    'email-compose-file-unavailable',
  );
  expect(listEmailFiles(db, owner.draftId)).toEqual([]);
});
it('detects same-size tampering in an owned copy', async () => {
  const staged = await store.stageComposeFiles(owner, [await selected()]);
  const ids = staged.map((f) => f.attachmentId),
    [verified] = await store.resolveComposeFiles(owner, ids);
  await writeFile(verified!.path, 'other');
  await expect(store.resolveComposeFiles(owner, ids)).rejects.toThrow('email-compose-file-changed');
});
it('cleans only removed unleased copies belonging to this draft', async () => {
  const staged = await store.stageComposeFiles(owner, [await selected()]);
  const [verified] = await store.resolveComposeFiles(
    owner,
    staged.map((f) => f.attachmentId),
  );
  await store.releaseComposeFiles(owner);
  expect(await readFile(verified!.path, 'utf8')).toBe('first');
  removeEmailFile(db, owner.draftId, staged[0]!.attachmentId, owner.accountId, owner.generation);
  await store.releaseComposeFiles(owner);
  await expect(stat(verified!.path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps unknown-attempt bytes and limits attempt resolution to its immutable file set', async () => {
  const staged = await store.stageComposeFiles(owner, [await selected('one.txt'), await selected('two.txt')]);
  const [verified] = await store.resolveComposeFiles(owner, [staged[0]!.attachmentId]);
  recordProviderRevision(db, {
    draftId: owner.draftId,
    localRevision: 1,
    operationId: 'save',
    stage: 'committed',
    now: 3,
    snapshot: {
      binding: {
        provider: 'gmail',
        accountId: owner.accountId,
        generation: owner.generation,
        draftId: 'native',
        messageId: 'message',
      },
      revision: { provider: 'gmail', token: 'message', semanticFingerprint: 'a'.repeat(64) },
      message: {
        from: 'me@example.test',
        to: ['ana@example.test'],
        cc: [],
        bcc: [],
        subject: 'Test',
        html: 'Hello',
        text: 'Hello',
        semanticFingerprint: 'a'.repeat(64),
        thread: null,
        files: [verified!],
      },
    },
  });
  const attempt = authorizeEmailAttempt(db, owner.draftId, 1, 4);
  consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, 5_004);
  recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, 5_005);
  removeEmailFile(db, owner.draftId, staged[0]!.attachmentId, owner.accountId, owner.generation);
  await store.releaseComposeFiles(owner);
  expect(await readFile(verified!.path, 'utf8')).toBe('first');
  expect(await store.resolveComposeFiles({ ...owner, attemptId: attempt.id }, [staged[0]!.attachmentId])).toHaveLength(
    1,
  );
  await expect(
    store.resolveComposeFiles({ ...owner, attemptId: attempt.id }, [staged[1]!.attachmentId]),
  ).rejects.toThrow('email-compose-file-unavailable');
  recordEmailOutcome(
    db,
    attempt.id,
    { kind: 'sent-confirmed', evidence: { nativeMessageId: 'sent', observedAt: 5_006 } },
    5_006,
  );
  await store.releaseComposeFiles(owner);
  await expect(stat(verified!.path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('can release removed unleased bytes after the local draft is discarded', async () => {
  const staged = await store.stageComposeFiles(owner, [await selected()]);
  const [verified] = await store.resolveComposeFiles(owner, [staged[0]!.attachmentId]);
  removeEmailFile(db, owner.draftId, staged[0]!.attachmentId, owner.accountId, owner.generation);
  db.prepare("UPDATE email_compose_drafts SET state='discarded' WHERE id=?").run(owner.draftId);
  await store.releaseComposeFiles(owner);
  await expect(stat(verified!.path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('stages and resolves held attachment bytes from a Unicode and ampersand filename', async () => {
  const source = await selected('native Ω & space.txt', 'native held bytes');
  const staged = await store.stageComposeFiles(owner, [source]);
  const [verified] = await store.resolveComposeFiles(owner, [staged[0]!.attachmentId]);
  expect(await readFile(verified!.path, 'utf8')).toBe('native held bytes');
  expect(JSON.stringify(staged)).not.toContain(directory);
  await writeFile(source, 'changed original');
  await rm(source);
  const [again] = await store.resolveComposeFiles(owner, [staged[0]!.attachmentId]);
  expect(await readFile(again!.path, 'utf8')).toBe('native held bytes');
});

async function assertPrivateCopy(file: string): Promise<void> {
  expect(await hasPrivateFileAccess(file)).toBe(true);
}
async function fileSymlinkOrSkip(
  target: string,
  link: string,
  context: { skip(note?: string): void },
): Promise<boolean> {
  try {
    await symlink(target, link);
    return true;
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      context.skip(
        'Windows file symlink privilege unavailable; directory junction, tamper, account and rollback checks still run',
      );
      return false;
    }
    throw error;
  }
}
it('refuses a selected file symlink when the host allows its creation', async (context) => {
  const source = await selected(),
    link = join(directory, 'selected-link.txt');
  if (!(await fileSymlinkOrSkip(source, link, context))) return;
  await expect(store.stageComposeFiles(owner, [link])).rejects.toThrow('unsafe-file-symlink');
});
it('refuses a file symlink substituted for an owned copy when the host allows its creation', async (context) => {
  const staged = await store.stageComposeFiles(owner, [await selected()]);
  const ids = staged.map((f) => f.attachmentId),
    [verified] = await store.resolveComposeFiles(owner, ids);
  await rm(verified!.path);
  if (!(await fileSymlinkOrSkip(await selected('replacement.txt'), verified!.path, context))) return;
  await expect(store.resolveComposeFiles(owner, ids)).rejects.toThrow('unsafe-file-symlink');
});
it.skipIf(process.platform !== 'win32')(
  'rejects selected NTFS alternate stream bytes without creating a held copy',
  async () => {
    const source = await selected('ordinary.txt'),
      stream = source + ':private';
    await writeFile(stream, 'stream bytes');
    await expect(store.stageComposeFiles(owner, [stream])).rejects.toThrow();
    expect(listEmailFiles(db, owner.draftId)).toEqual([]);
  },
);
