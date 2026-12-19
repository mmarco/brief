/**
 * add-personal-test-profiles task 8.4 (design D10): the run clone of the frozen fixture, on a generated frozen fixture
 * below an owned root in the temporary folder. No case reads the real owned root.
 */
import Database from 'better-sqlite3';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claimPersonalRoot,
  cloneFrozenFixture,
  defaultPersonalRoot,
  hasFrozenFixture,
  isPersonalProfile,
  personalProfileKind,
  type PersonalRootOptions,
} from '../../e2e/helpers/personalProfiles';
import { open } from '../../src/db/index';
import { fixtureContentHash, makeWritable, MANIFEST_FILE, verifyFixture } from '../../scripts/personal-profiles/freeze';
import { expectFileIndexOff } from './fileIndexPolicy';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) {
    makeWritable(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

function put(path: string, content: string | Buffer): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

function readOnly(path: string): void {
  const info = lstatSync(path);
  if (info.isDirectory()) for (const name of readdirSync(path)) readOnly(join(path, name));
  chmodSync(path, info.mode & 0o555);
}

/** An owned root with a frozen fixture whose rows record the identities of the fixture's own files. */
function sandbox(options: { manifest?: boolean } = {}): PersonalRootOptions & { root: string; frozen: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-run-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  mkdirSync(checkout);
  const root = defaultPersonalRoot(home);
  claimPersonalRoot({ root, home, checkout });
  const frozen = join(root, 'fixture', 'frozen');
  mkdirSync(frozen, { recursive: true });
  open(join(frozen, 'brief.db')).close();
  put(join(frozen, 'connector-state', 'knowledge-files', 'k1.bin'), 'knowledge');
  put(join(frozen, 'chat-draft-files', 'acct-1', 'draft', 'note.txt'), 'draft file');
  put(join(frozen, 'chat-draft-files', 'acct-1', 'tmp', 'part.txt'), 'temp file');
  put(join(frozen, 'source-files', 'gmail', 'acct-2', 'report.pdf'), 'pdf');
  const stat = (path: string) => statSync(join(frozen, path));
  const db = new Database(join(frozen, 'brief.db'));
  db.pragma('journal_mode = DELETE');
  db.pragma('foreign_keys = OFF');
  const knowledge = stat('connector-state/knowledge-files/k1.bin');
  db.prepare(
    `INSERT INTO knowledge_added_files(id, name, bytes, digest, device, inode, state, added_at, updated_at)
     VALUES('k1', 'notes.txt', 9, 'd', ?, ?, 'ready', 1, 1)`,
  ).run(String(knowledge.dev), String(knowledge.ino));
  const draft = stat('chat-draft-files/acct-1/draft/note.txt');
  const id = 'f'.repeat(64);
  db.prepare(
    `INSERT INTO chat_draft_files(id, draft_id, account_id, filename, bytes, digest, relative_path, generation, state,
       expected_device, expected_inode) VALUES(?, 'd1', 'acct-1', 'note.txt', 10, 'd', 'acct-1/draft/note.txt', 1, 'ready', ?, ?)`,
  ).run(id, draft.dev, draft.ino);
  const temp = stat('chat-draft-files/acct-1/tmp/part.txt');
  db.prepare(
    `INSERT INTO chat_draft_file_jobs(file_id, phase, temp_relative_path, expected_device, expected_inode)
     VALUES(?, 'writing', 'acct-1/tmp/part.txt', ?, ?)`,
  ).run(id, temp.dev, temp.ino);
  const pdf = stat('source-files/gmail/acct-2/report.pdf');
  db.prepare(
    `INSERT INTO source_file_names(source, account_id, attachment_id, fingerprint, basename, name_key, minute, token,
       device, inode) VALUES('gmail', 'acct-2', 'att', 'fp', 'report.pdf', 'report.pdf', 'm', 't', ?, ?)`,
  ).run(pdf.dev, pdf.ino);
  db.close();
  if (options.manifest !== false)
    writeFileSync(
      join(frozen, MANIFEST_FILE),
      JSON.stringify({ tool: 'brief-personal-fixture', contentHash: fixtureContentHash(frozen) }),
    );
  readOnly(frozen);
  return { root, home, checkout, frozen };
}

function identities(dir: string): Record<string, string> {
  const db = new Database(join(dir, 'brief.db'), { readonly: true });
  try {
    const k = db.prepare("SELECT device, inode FROM knowledge_added_files WHERE id='k1'").get() as {
      device: string;
      inode: string;
    };
    const d = db.prepare('SELECT expected_device d, expected_inode i FROM chat_draft_files').get() as {
      d: number;
      i: number;
    };
    const j = db.prepare('SELECT expected_device d, expected_inode i FROM chat_draft_file_jobs').get() as {
      d: number;
      i: number;
    };
    const s = db.prepare('SELECT device d, inode i FROM source_file_names').get() as { d: number; i: number };
    return {
      knowledge: `${k.device}:${k.inode}`,
      draft: `${d.d}:${d.i}`,
      job: `${j.d}:${j.i}`,
      source: `${s.d}:${s.i}`,
    };
  } finally {
    db.close();
  }
}

function actual(dir: string): Record<string, string> {
  const of = (path: string) => {
    const info = statSync(join(dir, path));
    return `${info.dev}:${info.ino}`;
  };
  return {
    knowledge: of('connector-state/knowledge-files/k1.bin'),
    draft: of('chat-draft-files/acct-1/draft/note.txt'),
    job: of('chat-draft-files/acct-1/tmp/part.txt'),
    source: of('source-files/gmail/acct-2/report.pdf'),
  };
}

describe('the run clone of the frozen fixture', () => {
  it('reports whether a frozen fixture exists without making the root', () => {
    const box = sandbox();
    expect(hasFrozenFixture(box)).toBe(true);
    const empty = { ...box, root: join(box.home!, 'Library', 'Application Support', 'Brief-Validation', 'other') };
    expect(hasFrozenFixture(empty)).toBe(false);
    expect(existsSync(empty.root)).toBe(false);
  });

  it('clones the fixture to runs/<id> with write access and the run marker, and leaves the fixture unchanged', async () => {
    const box = sandbox();
    const clone = await cloneFrozenFixture(box);
    expect(clone.dir).toBe(join(box.root, 'runs', clone.id));
    expect(statSync(join(clone.dir, 'brief.db')).mode & 0o200).toBe(0o200);
    expect(statSync(join(clone.dir, 'chat-draft-files', 'acct-1')).mode & 0o200).toBe(0o200);
    expect(personalProfileKind(clone.dir)).toBe('run');
    expect(isPersonalProfile(clone.dir, box)).toBe(true);
    // The app can write the clone.
    const db = new Database(join(clone.dir, 'brief.db'));
    db.prepare("UPDATE knowledge_added_files SET updated_at=2 WHERE id='k1'").run();
    db.close();
    expect(verifyFixture(box.frozen).tool).toBe('brief-personal-fixture');
    expect(statSync(join(box.frozen, 'brief.db')).mode & 0o222).toBe(0);
    clone.remove();
    expect(existsSync(clone.dir)).toBe(false);
  });

  it("records the clone's own file identities in the clone's database", async () => {
    const box = sandbox();
    const before = identities(box.frozen);
    const clone = await cloneFrozenFixture(box);
    expect(identities(clone.dir)).toEqual(actual(clone.dir));
    // The fixture keeps its own values.
    expect(identities(box.frozen)).toEqual(before);
    clone.remove();
  });

  it('turns the file index off in the clone, also when the fixture stores no file index policy', async () => {
    const box = sandbox();
    const clone = await cloneFrozenFixture(box);
    expectFileIndexOff(join(clone.dir, 'brief.db'));
    clone.remove();
  });

  it('refuses a fixture without a manifest or with a changed file, and makes no clone', async () => {
    const box = sandbox({ manifest: false });
    await expect(cloneFrozenFixture(box)).rejects.toThrow(/no manifest/);
    const changed = sandbox();
    makeWritable(changed.frozen);
    writeFileSync(join(changed.frozen, 'source-files', 'gmail', 'acct-2', 'report.pdf'), 'changed');
    await expect(cloneFrozenFixture(changed)).rejects.toThrow(/does not match/);
    for (const root of [box.root, changed.root])
      expect(existsSync(join(root, 'runs')) ? readdirSync(join(root, 'runs')) : []).toEqual([]);
  });

  it('removes only a directory that carries the run marker', async () => {
    const box = sandbox();
    const clone = await cloneFrozenFixture(box);
    rmSync(join(clone.dir, '.brief-personal-profile.json'));
    expect(() => clone.remove()).toThrow(/run clone/);
    expect(existsSync(clone.dir)).toBe(true);
  });
});
