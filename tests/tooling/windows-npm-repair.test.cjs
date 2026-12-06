const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process');
test('native bootstrap repairs missing npm even when node.exe already matches', () => {
  const lock = require('../../resources/windows-dev-tools.lock.json'),
    node = lock.tools.find((t) => t.id === 'node'),
    npm = lock.tools.find((t) => t.id === 'npm');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-npm-repair-'));
  const target = path.join(root, 'tools/node', node.version);
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(target, 'node.exe'));
  const downloads = path.join(root, 'downloads');
  fs.mkdirSync(downloads);
  const archive = path.basename(new URL(node.url).pathname);
  fs.copyFileSync(
    path.join(require('../../scripts/windows/state-root.cjs').defaultStateRoot(), 'downloads', archive),
    path.join(downloads, archive),
  );
  const manifest = path.join(root, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ tools: [node, npm] }));
  const r = spawnSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.resolve('scripts/windows/install-artifact.ps1'),
      '-Id',
      'node',
      '-ManifestPath',
      manifest,
      '-StateRoot',
      root,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, Path: path.join(process.env.SystemRoot, 'System32') },
    },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(target, npm.bin)), 'bundled npm must be restored');
});
