import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeObsidianFs } from '../src/connectors/obsidian/fs';
import { walkVault } from '../src/connectors/obsidian/walk';
import { readNote } from '../src/connectors/obsidian/read';
import { fixturePayload } from '../src/index/testing/sourceFixture';
import { validateObsidianPayload } from '../src/source/payloads/obsidian';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 4 });
});
it.skipIf(process.platform !== 'win32')(
  'reads ordinary NTFS notes with zero reported blocks and excludes directory junction escapes',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-obsidian-Ω & '));
    roots.push(root);
    const vault = join(root, 'Vault'),
      outside = join(root, 'Outside');
    mkdirSync(vault);
    mkdirSync(outside);
    writeFileSync(join(vault, 'Note.md'), 'Native note bytes');
    writeFileSync(join(outside, 'Escape.md'), 'outside');
    symlinkSync(outside, join(vault, 'Linked'), 'junction');
    expect(statSync(join(vault, 'Note.md'), { bigint: true }).blocks).toBe(0n);
    const walked = walkVault(vault, nodeObsidianFs);
    expect(walked.complete).toBe(true);
    expect(walked.entries.map((e) => e.path)).toEqual(['Note.md']);
    expect(walked.entries[0]!.dataless).toBe(false);
    expect(readNote(vault, walked.entries[0]!, nodeObsidianFs)).toMatchObject({
      state: 'ok',
      text: 'Native note bytes',
    });
  },
);
it.each(['obsidian:C:\\Users\\Fixture\\Notes', 'obsidian:D:/Vault Ω & notes', 'obsidian:/Users/fixture/Notes'])(
  'validates a canonical local account key %s',
  (accountKey) => {
    const payload = { ...fixturePayload('windows-vault', 'obsidian') };
    Object.assign(payload, { accountKey });
    expect(() => validateObsidianPayload(payload)).not.toThrow();
  },
);
it.each(['obsidian:C:relative', 'obsidian:relative', 'obsidian:', 'obsidian:https://example.test/vault'])(
  'rejects a non-absolute account key %s',
  (accountKey) => {
    const payload = { ...fixturePayload('windows-vault', 'obsidian') };
    Object.assign(payload, { accountKey });
    expect(() => validateObsidianPayload(payload)).toThrow('invalid-obsidian-account');
  },
);

it.each([0x1000, 0x40000, 0x400000])(
  'treats native recall attribute %s as unavailable without opening bytes',
  async (attribute) => {
    const { windowsAttributesNeedRecall } = await import('../src/shared/node/fileIdentity');
    expect(windowsAttributesNeedRecall(attribute | 0x20)).toBe(true);
  },
);
it.each([0, 0x20, 0x200, 0x80000, 0x100000])(
  'does not treat allocation or pin policy attribute %s as missing bytes',
  async (attribute) => {
    const { windowsAttributesNeedRecall } = await import('../src/shared/node/fileIdentity');
    expect(windowsAttributesNeedRecall(attribute)).toBe(false);
  },
);
it('rechecks placeholder facts before opening and preserves incomplete-walk evidence on metadata refusal', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-obsidian-recall-'));
  roots.push(root);
  writeFileSync(join(root, 'Note.md'), 'owned note');
  let checks = 0;
  const open = vi.fn(nodeObsidianFs.openSync);
  const port = { ...nodeObsidianFs, openSync: open, isDataless: () => ++checks > 1 };
  const entry = walkVault(root, port).entries[0]!;
  expect(entry.dataless).toBe(false);
  expect(readNote(root, entry, port)).toEqual({ state: 'not-downloaded' });
  expect(open).not.toHaveBeenCalled();
  const refused = {
    ...nodeObsidianFs,
    isDataless: () => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    },
  };
  expect(walkVault(root, refused)).toMatchObject({ complete: false, blocked: true, entries: [] });
});
