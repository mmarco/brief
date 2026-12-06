const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('fs'),
  os = require('os'),
  path = require('path'),
  { spawnSync } = require('child_process'),
  crypto = require('crypto');
test('hash mismatch leaves a previous install intact', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-artifact-'));
  const target = path.join(root, 'tools/probe/9.9.9');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'marker'), 'previous');
  fs.mkdirSync(path.join(root, 'downloads'));
  fs.writeFileSync(path.join(root, 'downloads', 'probe.zip'), 'invalid archive');
  const manifest = path.join(root, 'lock.json');
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      tools: [
        {
          id: 'probe',
          version: '9.9.9',
          bin: 'probe.exe',
          format: 'zip',
          url: 'https://example.invalid/probe.zip',
          sha256: '0'.repeat(64),
        },
      ],
    }),
  );
  const r = spawnSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.resolve('scripts/windows/install-artifact.ps1'),
      '-Id',
      'probe',
      '-ManifestPath',
      manifest,
      '-StateRoot',
      root,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /hash-mismatch/);
  assert.equal(fs.readFileSync(path.join(target, 'marker'), 'utf8'), 'previous');
});
test('bad executable cannot replace a previous verified directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-candidate-'));
  const target = path.join(root, 'tools/probe/9.9.9');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'marker'), 'previous');
  fs.mkdirSync(path.join(root, 'downloads'));
  const candidate = path.join(root, 'probe.exe');
  fs.writeFileSync(candidate, 'invalid PE');
  const archive = path.join(root, 'downloads', 'probe.zip');
  const pwsh = process.env.PWSH_EXE || 'pwsh.exe';
  let r = spawnSync(
    pwsh,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Compress-Archive -LiteralPath $args[0] -DestinationPath $args[1]',
      candidate,
      archive,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  // PowerShell -Command treats trailing tokens as expressions; use a small owned script.
  if (r.status !== 0) {
    const script = path.join(root, 'zip.ps1');
    fs.writeFileSync(script, 'param($Source,$Target)\nCompress-Archive -LiteralPath $Source -DestinationPath $Target');
    r = spawnSync(pwsh, ['-NoProfile', '-File', script, candidate, archive], { encoding: 'utf8', windowsHide: true });
  }
  assert.equal(r.status, 0, r.stderr);
  const manifest = path.join(root, 'lock.json');
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      tools: [
        {
          id: 'probe',
          version: '9.9.9',
          bin: 'probe.exe',
          format: 'zip',
          url: 'https://example.invalid/probe.zip',
          sha256: crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
        },
      ],
    }),
  );
  r = spawnSync(
    pwsh,
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.resolve('scripts/windows/install-artifact.ps1'),
      '-Id',
      'probe',
      '-ManifestPath',
      manifest,
      '-StateRoot',
      root,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /postinstall-verification-failed|candidate-verification-failed|Program 'probe.exe' failed to run/,
  );
  assert.ok(fs.existsSync(path.join(target, 'marker')), 'previous install must remain at its original path');
});
