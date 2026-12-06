import { expect, it } from 'vitest';
import { mkdtemp, writeFile, rm, access, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { open } from '../../db';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { acceptSourceRetention } from '../../db/source/sourceRetention';
import { createEmailDraft, readEmailDraft } from '../../db/email-compose/drafts';
import { createComposeFileStore } from './files';
import { createEmailComposeCleanup } from './retention';

it('quiesces and removes only the deleting account private files and preparation in bounded batches', async () => {
  const db = open(':memory:'),
    root = await realpath(await mkdtemp(join(tmpdir(), 'brief-email-cleanup-')));
  try {
    const selected = activateAccount(db, 'gmail', 'one@example.test', null, 'unavailable');
    const sibling = activateAccount(db, 'gmail', 'two@example.test', null, 'unavailable');
    const fields = { to: '', cc: '', bcc: '', subject: '', markdown: '' };
    const make = (owner = selected) =>
      createEmailDraft(db, {
        accountId: owner.account.id,
        provider: 'gmail',
        generation: owner.connection.generation,
        kind: 'new',
        fields,
        now: 1,
      });
    const drafts = Array.from({ length: 53 }, () => make()),
      other = make(sibling);
    const source = join(root, 'source.txt');
    await writeFile(source, 'owned bytes');
    const filesRoot = join(root, 'private');
    const store = createComposeFileStore({ db: () => db, root: filesRoot, now: () => 1 });
    await store.stageComposeFiles(
      {
        accountId: selected.account.id,
        generation: selected.connection.generation,
        draftId: drafts[0]!.id,
        revision: 1,
      },
      [source],
    );
    await store.stageComposeFiles(
      { accountId: sibling.account.id, generation: sibling.connection.generation, draftId: other.id, revision: 1 },
      [source],
    );
    let stopped = false;
    const cleanup = createEmailComposeCleanup({
      db: () => db,
      filesRoot,
      quiesceAccount: async () => {
        stopped = true;
      },
    });
    await expect(cleanup.deleteAccount(selected.account.id)).rejects.toThrow('email-compose-account-not-deleting');
    acceptSourceRetention(db, ['gmail'], 'delete', { accountKey: 'one@example.test' });
    await cleanup.deleteAccount(selected.account.id);
    expect(stopped).toBe(true);
    expect(drafts.every((draft) => readEmailDraft(db, draft.id) === null)).toBe(true);
    expect(readEmailDraft(db, other.id)).not.toBeNull();
    const folder = (id: string) => join(filesRoot, createHash('sha256').update(id).digest('hex'));
    await expect(access(folder(selected.account.id))).rejects.toThrow();
    await expect(access(folder(sibling.account.id))).resolves.toBeUndefined();
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
