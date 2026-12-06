import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { bindObsidianVault, setObsidianAccountState } from '../../../db/obsidian/obsidian';
import { seedRecord } from '../../../db/rag/testing';
import { runObsidianSource } from '../../obsidianSourceDriver';
import { isAllowedExternalUrl } from '../../externalUrls';
import { OPEN_REFUSAL_MESSAGE, obsidianOpenUri, openInObsidian } from './openInObsidian';

let dir: string, vault: string, db: Db, accountId: string;
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-obsidian-open-')));
  vault = join(dir, 'My Vault');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  mkdirSync(join(vault, 'Café'));
  writeFileSync(join(vault, 'Café', 'Plan ü.md'), 'plan');
  writeFileSync(join(vault, 'Gone.md'), 'gone');
  db = open(':memory:');
  accountId = ensureSourceAccount(db, 'obsidian', `obsidian:${vault}`).id;
  setSourceEnabled(db, accountId, true);
  const st = statSync(vault, { bigint: true });
  bindObsidianVault(db, accountId, { path: vault, device: String(st.dev), inode: String(st.ino), name: 'My Vault' }, 1);
  await runObsidianSource(db, { accountId, signal: new AbortController().signal });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const idOf = (path: string): string =>
  db.prepare('SELECT record_id FROM obsidian_notes WHERE path=?').pluck().get(path) as string;
const deps = () => ({ openExternal: vi.fn(async (_uri: string) => undefined), appAvailable: () => true });

describe('Open in Obsidian', () => {
  it('builds the request in main from the stored note, encoding spaces and non-ASCII', async () => {
    const d = deps();
    expect(await openInObsidian(db, idOf('Café/Plan ü.md'), d)).toEqual({ ok: true });
    const uri = d.openExternal.mock.calls[0]![0] as string;
    expect(uri).toBe(obsidianOpenUri(join(vault, 'Café', 'Plan ü.md')));
    expect(new URL(uri).searchParams.get('path')).toBe(join(vault, 'Café', 'Plan ü.md'));
    expect(uri).not.toMatch(/[ üé]/);
    expect(decodeURIComponent(uri.slice('obsidian://open?path='.length))).toBe(join(vault, 'Café', 'Plan ü.md'));
  });
  it('refuses removed notes, unavailable or blocked vaults, other sources, and a Mac without Obsidian', async () => {
    const gone = idOf('Gone.md');
    rmSync(join(vault, 'Gone.md'));
    await runObsidianSource(db, { accountId, signal: new AbortController().signal });
    const d = deps();
    expect(await openInObsidian(db, gone, d)).toEqual({ ok: false, error: OPEN_REFUSAL_MESSAGE.removed });
    const gmail = seedRecord(db, 'gmail', 'm');
    expect(await openInObsidian(db, gmail.id, d)).toEqual({ ok: false, error: OPEN_REFUSAL_MESSAGE['not-a-note'] });
    const plan = idOf('Café/Plan ü.md');
    expect(await openInObsidian(db, plan, { ...d, appAvailable: () => false })).toEqual({
      ok: false,
      error: OPEN_REFUSAL_MESSAGE['not-installed'],
    });
    setObsidianAccountState(db, accountId, { access_state: 'permission-needed' }, 2);
    expect(await openInObsidian(db, plan, d)).toEqual({ ok: false, error: OPEN_REFUSAL_MESSAGE['vault-unavailable'] });
    setObsidianAccountState(db, accountId, { access_state: 'connected' }, 3);
    renameSync(vault, `${vault}-away`);
    expect(await openInObsidian(db, plan, d)).toEqual({ ok: false, error: OPEN_REFUSAL_MESSAGE['vault-unavailable'] });
    expect(d.openExternal).not.toHaveBeenCalled();
  });
  it('refuses a note whose path another file took since the last check', async () => {
    const plan = idOf('Café/Plan ü.md');
    renameSync(join(vault, 'Café', 'Plan ü.md'), join(vault, 'Café', 'Moved.md'));
    writeFileSync(join(vault, 'Café', 'Plan ü.md'), 'another note');
    const d = deps();
    expect(await openInObsidian(db, plan, d)).toEqual({ ok: false, error: OPEN_REFUSAL_MESSAGE.moved });
    expect(d.openExternal).not.toHaveBeenCalled();
  });
  it('leaves the general external-URL allowlist refusing obsidian:', () => {
    expect(isAllowedExternalUrl('obsidian://open?path=%2Ftmp%2Fa.md')).toBe(false);
    expect(isAllowedExternalUrl('obsidian://new?vault=x&content=y')).toBe(false);
  });
});
