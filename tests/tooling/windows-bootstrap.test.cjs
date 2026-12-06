const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyInstalls, mergePath } = require('../../scripts/windows/install-tools.cjs');
test('resume keeps verified steps and rerun installs nothing', async () => {
  const verified = new Set(['node']);
  const installed = [];
  const io = {
    verified: async (a) => verified.has(a.id),
    install: async (a) => {
      installed.push(a.id);
      verified.add(a.id);
    },
    save: async () => {},
  };
  const actions = [{ id: 'node' }, { id: 'uv' }];
  assert.deepEqual((await applyInstalls(actions, io)).completed, ['node', 'uv']);
  assert.deepEqual(installed, ['uv']);
  await applyInstalls(actions, io);
  assert.deepEqual(installed, ['uv']);
});
test('rejects hash mismatch without replacing previous installation', async () => {
  let old = 'verified-original';
  const io = {
    verified: async () => false,
    install: async () => {
      throw Object.assign(new Error('bad'), { code: 'hash-mismatch' });
    },
    save: async () => {
      old = 'replaced';
    },
  };
  const result = await applyInstalls([{ id: 'node' }], io);
  assert.equal(result.failed[0].code, 'hash-mismatch');
  assert.equal(result.exitCode, 1);
  assert.equal(old, 'verified-original');
});
test('preserves unrelated user PATH and uses literal case insensitive entries', () => {
  assert.equal(
    mergePath('C:\\other;C:\\Tools', ['c:\\tools', 'C:\\María & files']),
    'C:\\María & files;C:\\other;C:\\Tools',
  );
});
test('bootstrap can plan when no Node is on PATH', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const pwsh = process.env.PWSH_EXE;
  assert.ok(pwsh, 'test runner supplies absolute PowerShell path');
  const result = spawnSync(pwsh, ['-NoProfile', '-File', path.resolve('scripts/setup-windows.ps1'), '-PlanOnly'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).actions[0].id, 'node');
});
test('restart remains blocked rather than a completed installation', async () => {
  const r = await applyInstalls([{ id: 'compiler' }], {
    verified: async () => false,
    install: async () => {
      throw Object.assign(Error('restart'), { code: 'restart-required' });
    },
    save: async () => {},
  });
  assert.equal(r.restartNeeded, true);
  assert.equal(r.blocked[0].id, 'compiler');
  assert.equal(r.completed.length, 0);
  assert.equal(r.exitCode, 3);
});
