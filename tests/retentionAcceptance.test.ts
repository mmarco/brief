import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db';
import {
  assertOwnedRetentionLab,
  retentionAcceptanceEnv,
  seedOwnedRetentionLab,
} from '../src/index/testing/retentionAcceptance';

const roots: string[] = [];
const root = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-ws09-')));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('owned retention acceptance setup', () => {
  it('refuses a nonempty root before writing or changing a sentinel', async () => {
    const dir = root();
    writeFileSync(join(dir, 'original'), 'untouched');
    await expect(seedOwnedRetentionLab(dir, 'two-accounts')).rejects.toThrow(/empty|owned/);
    expect(readFileSync(join(dir, 'original'), 'utf8')).toBe('untouched');
  });

  it('refuses a linked root and leaves its target untouched', async () => {
    const dir = root(),
      target = root();
    const linked = join(dir, 'brief-ws09-linked');
    symlinkSync(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(seedOwnedRetentionLab(linked, 'two-accounts')).rejects.toThrow(/linked|owned/);
    expect(() => readFileSync(join(target, '.ws09-owned.json'))).toThrow();
  });

  it('refuses an already open profile rather than overwriting it', async () => {
    const dir = root();
    mkdirSync(join(dir, 'profile'));
    const db = open(join(dir, 'profile', 'brief.db'));
    try {
      db.prepare('CREATE TABLE ws09_sentinel(value TEXT)').run();
      db.prepare("INSERT INTO ws09_sentinel VALUES('untouched')").run();
      await expect(seedOwnedRetentionLab(dir, 'two-accounts')).rejects.toThrow(/empty|owned/);
      expect(db.prepare('SELECT value FROM ws09_sentinel').pluck().get()).toBe('untouched');
    } finally {
      db.close();
    }
  });

  it('two accounts share one DB and retain distinct account-scoped native identities', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'two-accounts');
    assertOwnedRetentionLab(lab);
    const db = open(lab.dbPath);
    try {
      const records = db
        .prepare('SELECT id, account_id, native_key FROM source_records ORDER BY account_id')
        .all() as Array<{ id: string; account_id: string; native_key: string }>;
      expect(records).toHaveLength(2);
      expect(new Set(records.map((r) => r.id)).size).toBe(2);
      expect(new Set(records.map((r) => r.account_id)).size).toBe(2);
      expect(new Set(records.map((r) => r.native_key)).size).toBe(1);
      expect(lab.accounts.map((a) => a.source)).toEqual(['gmail', 'gmail']);
    } finally {
      db.close();
    }
  });

  it('refuses a lab manifest with an external path', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'two-accounts');
    expect(() => assertOwnedRetentionLab({ ...lab, dbPath: join(tmpdir(), 'brief.db') })).toThrow(/owned/);
  });

  it('fixture launch has no real credentials or external store paths', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'two-accounts');
    const env = retentionAcceptanceEnv(lab, 'http://127.0.0.1:12345');
    expect(env.ANTHROPIC_API_KEY).toBe('');
    expect(env.LLMAPI_API_KEY).toBe('');
    expect(env.BRIEF_OLLAMA_ORIGIN).toBe('http://127.0.0.1:12345');
    expect(env.BRIEF_LLM_LLAMACPP_URL).toBeUndefined();
    expect(() => retentionAcceptanceEnv(lab, 'http://[::1]:12345')).toThrow(/loopback/);
    expect(() => retentionAcceptanceEnv(lab, 'https://example.test/model')).toThrow(/loopback/);
    expect(() => retentionAcceptanceEnv(lab, 'http://127.0.0.1.example.test')).toThrow(/loopback/);
  });

  it('shadows unsafe ambient values when the native launcher merges its parent environment', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'two-accounts');
    vi.stubEnv('BRIEF_OBSIDIAN_FIXTURE', '/external/vault');
    vi.stubEnv('IMSG_STUB_SCENARIO', 'ambient');
    vi.stubEnv('OTHER_API_KEY', 'synthetic-key');
    const effective = { ...process.env, ...retentionAcceptanceEnv(lab) };
    expect(effective.BRIEF_OBSIDIAN_FIXTURE).toBeUndefined();
    expect(effective.IMSG_STUB_SCENARIO).toBeUndefined();
    expect(effective.OTHER_API_KEY).toBeUndefined();
  });

  it('Drive setup retains two explicitly read sanitized versions without an original or preview file', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'drive-versions');
    const db = open(lab.dbPath);
    try {
      for (const record of lab.records) {
        const versions = db
          .prepare('SELECT value_json FROM source_record_versions WHERE record_id=? ORDER BY seq')
          .pluck()
          .all(record.recordId) as string[];
        expect(versions).toHaveLength(2);
        expect(versions[0]).toContain('ws09-version-a');
        expect(versions[1]).toContain('ws09-version-b');
      }
      expect(db.prepare('SELECT count(*) FROM google_drive_files WHERE read_body IS NOT NULL').pluck().get()).toBe(2);
    } finally {
      db.close();
    }
  });

  it('private setup holds an immutable orphaned Messages attempt and file lease without dispatch', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'private-work');
    const db = open(lab.dbPath);
    try {
      expect(db.prepare('SELECT count(*) FROM imessage_send_batches').pluck().get()).toBe(1);
      expect(db.prepare('SELECT count(*) FROM imessage_send_file_leases').pluck().get()).toBe(1);
      expect(db.prepare('SELECT count(*) FROM imessage_send_authorizations').pluck().get()).toBe(0);
      expect(db.prepare('SELECT count(*) FROM chat_drafts').pluck().get()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('legacy setup upgrades owned pre-079 evidence without fabricating whole coverage', async () => {
    const lab = await seedOwnedRetentionLab(root(), 'legacy');
    const db = open(lab.dbPath);
    try {
      const item = db.prepare('SELECT body_snapshot,sent_as FROM chat_context_items').get() as {
        body_snapshot: string;
        sent_as: string;
      };
      expect(item.body_snapshot).toBe('ws09-legacy-snippet');
      expect(item.sent_as).toBe('snippet');
    } finally {
      db.close();
    }
  });
});
