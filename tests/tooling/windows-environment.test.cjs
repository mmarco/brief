const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..'),
  file = path.join(root, '.codex/environments/environment.toml');
function environment() {
  const python =
    process.env.BRIEF_TEST_PYTHON ||
    path.join(os.homedir(), '.local/share/brief-dev/python-tools/repowise/Scripts/python.exe');
  return JSON.parse(
    execFileSync(python, ['-c', 'import sys,tomllib,json;print(json.dumps(tomllib.loads(sys.stdin.read())))'], {
      input: fs.readFileSync(file, 'utf8'),
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
}
test('the inspected app schema uses a native Windows setup override and preserves npm ci elsewhere', () => {
  const config = environment();
  assert.equal(config.version, 1);
  assert.equal(config.setup.script, 'npm ci');
  assert.equal(config.setup.win32.script, 'pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode Full');
  assert.equal(config.setup.windows, undefined);
  for (const name of ['Doctor', 'Check', 'Test', 'Dev (owned profile)']) {
    const action = config.actions.find((value) => value.name === name);
    assert.equal(action.platform, 'win32');
    assert.match(action.command, /pwsh -NoProfile -File scripts\/windows\/worktree-action.ps1 -Action /);
  }
});
test('Git permits only the reviewed environment file and continues ignoring private Codex state', () => {
  const paths = ['.codex/environments/environment.toml', '.codex/private.json', '.codex/environments/private.json'];
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], {
    cwd: root,
    input: paths.join('\n') + '\n',
    encoding: 'utf8',
    windowsHide: true,
  })
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(ignored, paths.slice(1));
});
