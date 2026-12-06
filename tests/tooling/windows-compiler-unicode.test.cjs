const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process');
test('real ARM64 compile works under a Unicode and metacharacter probe root', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "Brief María & O'Brien %TEMP% ! "));
  const r = spawnSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    ['-NoProfile', '-File', path.resolve('scripts/windows/compiler-smoke.ps1'), '-StateRoot', root],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const evidence = JSON.parse(fs.readFileSync(path.join(root, 'compiler-evidence.json'), 'utf8'));
  assert.equal(evidence.peMachine, '0xaa64');
});
