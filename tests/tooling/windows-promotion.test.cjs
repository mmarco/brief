const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('fs'),
  os = require('os'),
  path = require('path'),
  { spawnSync } = require('child_process');
function run(body, root) {
  const script = path.join(root, 'test.ps1');
  fs.writeFileSync(script, "param($Root,$Helper)\n$ErrorActionPreference='Stop'\n. $Helper\n" + body);
  return spawnSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    ['-NoProfile', '-File', script, root, path.resolve('scripts/windows/promote-directory.ps1')],
    { encoding: 'utf8', windowsHide: true },
  );
}
test('failed directory promotion restores the prior working path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-promotion-'));
  const r = run(
    `$target=Join-Path $Root 'tool'
$candidate=Join-Path $Root 'candidate'
[IO.Directory]::CreateDirectory($target)|Out-Null
[IO.Directory]::CreateDirectory($candidate)|Out-Null
[IO.File]::WriteAllText((Join-Path $target 'marker'),'old')
$script:turn=0
try{Move-VerifiedDirectory -Candidate $candidate -Target $target -StateRoot $Root -Move {param($From,$To) $script:turn++;if($script:turn -eq 2){throw 'sharing-violation'};[IO.Directory]::Move($From,$To)}}catch{}
if($script:turn -ne 3){throw 'rollback-not-exercised'}
if(-not(Test-Path -LiteralPath (Join-Path $target 'marker'))){throw 'working-path-lost'}
`,
    root,
  );
  assert.equal(r.status, 0, r.stderr);
});
test('an interrupted promotion journal restores the old directory before retry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-recover-')),
    target = path.join(root, 'tool'),
    backup = target + '.previous-owned';
  fs.mkdirSync(backup);
  fs.writeFileSync(path.join(backup, 'marker'), 'old');
  fs.writeFileSync(
    target + '.promotion.json',
    JSON.stringify({ target, backup, candidate: path.join(root, 'candidate') }),
  );
  const r = run("Repair-VerifiedDirectory -Target (Join-Path $Root 'tool') -StateRoot $Root\n", root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(target, 'marker'), 'utf8'), 'old');
});
test('transient Windows sharing denial is retried without losing ownership', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-sharing-'));
  const r = run(
    "$script:attempt=0\nMove-DirectoryWithRetry -From 'owned-a' -To 'owned-b' -Move {param($A,$B) $script:attempt++;if($script:attempt -lt 3){throw [UnauthorizedAccessException]::new('held by scanner')}} -Wait {}\nif($script:attempt -ne 3){throw 'retry-not-exercised'}\n",
    root,
  );
  assert.equal(r.status, 0, r.stderr);
});
