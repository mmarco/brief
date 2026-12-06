const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveWorktree, mergeHook, refreshIndexes } = require('../../scripts/windows/worktree-index.cjs');
test('linked Git files resolve per-worktree and common directories', () => {
  const git = (args) =>
    args.includes('--git-dir')
      ? 'C:/repo/.git/worktrees/a'
      : args.includes('--git-common-dir')
        ? 'C:/repo/.git'
        : args.includes('HEAD')
          ? 'abc123'
          : 'C:/branch';
  const a = resolveWorktree('C:/branch', git);
  assert.equal(a.gitDir, 'C:/repo/.git/worktrees/a');
  assert.equal(a.commonDir, 'C:/repo/.git');
  assert.equal(a.head, 'abc123');
});
test('preserves existing hook exactly once and backgrounds refresh', () => {
  const before = '#!/bin/sh\necho existing\n';
  const first = mergeHook(before, 'post-commit', 'C:/María & scripts/refresh.ps1', 'C:/PowerShell/pwsh.exe');
  assert.ok(first.includes('echo existing'));
  assert.equal(mergeHook(first, 'post-commit', 'C:/María & scripts/refresh.ps1', 'C:/PowerShell/pwsh.exe'), first);
  assert.ok(first.includes(' &\n'));
  assert.equal(first.match(/brief-index-refresh:start/g).length, 1);
});
test('serializes a worktree and releases its lock after refresh failure', async () => {
  let released = false;
  const io = {
    lock: async () => () => {
      released = true;
    },
    run: async () => {
      throw Error('offline');
    },
  };
  const result = await refreshIndexes({ root: 'owned' }, io);
  assert.equal(result.ok, false);
  assert.equal(released, true);
  assert.equal(
    (
      await refreshIndexes(
        { root: 'other' },
        {
          lock: async () => null,
          run: async () => {
            throw Error('must not run');
          },
        },
      )
    ).code,
    'already-running',
  );
});
test('apostrophes in hook paths are quoted as literal shell arguments', () => {
  const hook = mergeHook('', 'post-commit', "C:/O'Brien/refresh.ps1", 'pwsh.exe');
  assert.ok(hook.includes("'C:/O'\"'\"'Brien/refresh.ps1'"));
});
test('a competing refresh queues follow-up work for the active owner', async () => {
  let queued = false;
  const r = await refreshIndexes(
    { root: 'owned' },
    {
      lock: async () => null,
      queue: async () => {
        queued = true;
      },
    },
  );
  assert.equal(queued, true);
  assert.equal(r.code, 'queued');
});
test('Git Bash invokes the real PowerShell hook through Unicode and apostrophes', async () => {
  const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "brief hook María & O'Brien "));
  const script = path.join(root, 'refresh.ps1');
  const marker = path.join(root, 'marker');
  fs.writeFileSync(script, "param([string]$Hook)\n[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'marker'),$Hook)\n");
  const bash = path.join(
    require('../../scripts/windows/state-root.cjs').defaultStateRoot(),
    'tools/git/2.56.0.2/bin/bash.exe',
  );
  const r = spawnSync(
    bash,
    ['--noprofile', '--norc', '-c', mergeHook('', 'post-commit', script, process.env.PWSH_EXE || 'pwsh.exe')],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(r.status, 0, r.stderr);
  for (let i = 0; i < 40 && !fs.existsSync(marker); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'post-commit');
});
test('a live reused PID does not retain a lock from a different process birth', () => {
  const fs = require('fs'),
    os = require('os'),
    path = require('path');
  const { lockContext } = require('../../scripts/windows/worktree-index.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-lock-'));
  fs.writeFileSync(
    path.join(root, 'brief-index-refresh.lock'),
    JSON.stringify({ pid: process.pid, birth: 'old-process-birth', started: Date.now() }),
  );
  const release = lockContext({ gitDir: root });
  assert.equal(typeof release, 'function');
  release();
});

test('explicit setup waits for the active index owner before running its own current refresh', async () => {
  const { waitForContextLock } = require('../../scripts/windows/worktree-index.cjs');
  const events = [];
  let clock = 0,
    attempts = 0;
  const result = await refreshIndexes(
    { root: 'owned' },
    {
      lock: (context) =>
        waitForContextLock(context, {
          timeoutMs: 20,
          pollMs: 5,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
            events.push('wait');
          },
          lock: () => (++attempts === 3 ? () => events.push('release') : null),
        }),
      queue: () => {
        throw Error('explicit setup cannot claim a queued refresh is complete');
      },
      run: async (tool) => events.push(tool),
    },
  );
  assert.equal(result.code, 'refreshed');
  assert.deepEqual(events, ['wait', 'wait', 'repowise', 'jcodemunch', 'release']);
});
test('explicit index wait times out without starting tools or stealing the active lock', async () => {
  const { waitForContextLock } = require('../../scripts/windows/worktree-index.cjs');
  let clock = 0,
    attempts = 0;
  await assert.rejects(
    waitForContextLock(
      { root: 'owned' },
      {
        timeoutMs: 10,
        pollMs: 6,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        lock: () => {
          attempts++;
          return null;
        },
      },
    ),
    /worktree-index-lock-timeout/,
  );
  assert.equal(clock, 10);
  assert.equal(attempts, 3);
});
