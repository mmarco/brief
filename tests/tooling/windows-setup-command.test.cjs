const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '../..');
const windows = process.platform === 'win32' && process.arch === 'arm64';
function ownedRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-setup-owned 文-'));
  t.after(() => {
    const resolved = path.resolve(dir);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(resolved).startsWith('brief-setup-owned 文-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4 });
  });
  return dir;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
test(
  'cold setup builds its native owner before npm ci and preserves literal command arguments',
  { skip: !windows },
  async (t) => {
    const owned = ownedRoot(t);
    for (const relative of [
      'src/native/windows-process-host/host.c',
      'src/native/windows-process-host/bootstrap.cjs',
      'src/native/windows-process-host/package.json',
      'resources/sqlite-vec.lock.json',
    ]) {
      const target = path.join(owned, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, relative), target);
    }
    fs.writeFileSync(path.join(owned, 'package.json'), '{}');
    fs.writeFileSync(
      path.join(owned, 'package-lock.json'),
      JSON.stringify({ packages: { 'src/native/windows-process-host': { version: '1.0.0' } } }),
    );
    const { buildProcessHost } = require('../../scripts/windows/process-host-build.cjs');
    const result = buildProcessHost({ root: owned, bootstrap: true });
    assert.equal(result.status, 'built');
    assert.equal(fs.existsSync(path.join(owned, 'node_modules')), false);
    const hostPath = path.join(owned, 'src/native/windows-process-host/build/owned-process.exe');
    const { runSetupCommand } = require('../../scripts/windows/setup-command.cjs');
    const output = path.join(owned, 'literal.json');
    const literal = ['space 文', 'quotes " inside', ' & echo never | %PATH% !value! ', 'trailing\\'];
    await runSetupCommand(
      process.execPath,
      ['-e', "require('fs').writeFileSync(process.argv[1],JSON.stringify(process.argv.slice(2)))", output, ...literal],
      { root: owned, env: process.env, hostPath },
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), literal);
  },
);
test(
  'cancelled PowerShell setup settles its actual descendant and leaves unrelated work alive',
  { skip: !windows },
  async (t) => {
    const { runSetupCommand } = require('../../scripts/windows/setup-command.cjs');
    const owned = ownedRoot(t),
      ready = path.join(owned, 'ready.json');
    fs.writeFileSync(path.join(owned, 'grand.cjs'), 'setInterval(()=>{},1000)');
    fs.writeFileSync(
      path.join(owned, 'parent.ps1'),
      [
        'param([string]$NodePath,[string]$OwnedRoot)',
        "$child=Start-Process -FilePath $NodePath -ArgumentList ('\"{0}\"' -f (Join-Path $OwnedRoot 'grand.cjs')) -WindowStyle Hidden -PassThru",
        "@{pid=$child.Id}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $OwnedRoot 'ready.json')",
        'while($true){Start-Sleep -Milliseconds 100}',
      ].join('\n'),
    );
    const control = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const abort = new AbortController();
    let descendant, outcome;
    const running = runSetupCommand(
      process.env.PWSH_EXE || 'pwsh.exe',
      ['-NoProfile', '-File', path.join(owned, 'parent.ps1'), '-NodePath', process.execPath, '-OwnedRoot', owned],
      {
        root: owned,
        env: process.env,
        hostPath: path.join(root, 'src/native/windows-process-host/build/owned-process.exe'),
        signal: abort.signal,
      },
    ).then(
      () => {
        outcome = 'unexpected-success';
      },
      (error) => {
        outcome = error.code;
      },
    );
    try {
      for (let i = 0; i < 200 && !descendant; i++) {
        try {
          descendant = JSON.parse(fs.readFileSync(ready, 'utf8')).pid;
        } catch {}
        if (!descendant) await delay(25);
      }
      assert.ok(descendant, 'fixture descendant started');
      assert.equal(alive(descendant), true);
      abort.abort();
      await running;
      assert.equal(outcome, 'windows-setup-command-failed');
      assert.equal(alive(descendant), false);
      assert.equal(alive(control.pid), true);
    } finally {
      abort.abort();
      await running;
      if (descendant && alive(descendant)) process.kill(descendant);
      if (alive(control.pid)) {
        const closed = new Promise((resolve) => control.once('close', resolve));
        control.kill();
        await closed;
      }
    }
  },
);
