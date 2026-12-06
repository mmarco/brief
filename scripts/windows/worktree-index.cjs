const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
function gitAt(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, shell: false });
  if (r.status !== 0) throw Error('git-failed');
  return r.stdout.trim();
}
function resolveWorktree(root, git = (args) => gitAt(root, args)) {
  return {
    root: git(['rev-parse', '--show-toplevel']),
    gitDir: git(['rev-parse', '--path-format=absolute', '--git-dir']),
    commonDir: git(['rev-parse', '--path-format=absolute', '--git-common-dir']),
    head: git(['rev-parse', 'HEAD']),
  };
}
const quote = (s) => "'" + s.replace(/'/g, String.fromCharCode(39, 34, 39, 34, 39)) + "'";
function mergeHook(existing, hook, script, pwsh) {
  const clean = existing
    .replace(/# brief-index-refresh:start[\s\S]*?# brief-index-refresh:end\r?\n?/g, '')
    .replace(/\r\n/g, '\n');
  const prefix = (clean || '#!/bin/sh\n').replace(/\n*$/, '\n');
  return (
    prefix +
    '# brief-index-refresh:start\n' +
    quote(pwsh) +
    ' -NoProfile -File ' +
    quote(script) +
    ' -Hook ' +
    quote(hook) +
    ' >/dev/null 2>&1 &\n# brief-index-refresh:end\n'
  );
}
async function refreshIndexes(context, io) {
  const release = await io.lock(context);
  if (!release) {
    if (io.queue) {
      await io.queue(context);
      return { ok: true, code: 'queued' };
    }
    return { ok: true, code: 'already-running' };
  }
  try {
    await io.run('repowise', context);
    await io.run('jcodemunch', context);
    return { ok: true, code: 'refreshed' };
  } catch {
    return { ok: false, code: 'index-refresh-failed' };
  } finally {
    await release();
  }
}
function processBirth(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const command =
    '(Get-Process -Id ' + pid + ' -ErrorAction Stop).StartTime.ToUniversalTime().ToFileTimeUtc().ToString()';
  const r = spawnSync(process.env.PWSH_EXE || 'pwsh.exe', ['-NoProfile', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 10000,
  });
  return r.status === 0 ? r.stdout.trim() : null;
}
function lockContext(context) {
  fs.mkdirSync(context.gitDir, { recursive: true });
  const file = path.join(context.gitDir, 'brief-index-refresh.lock');
  const token = require('node:crypto').randomUUID();
  try {
    const fd = fs.openSync(file, 'wx');
    fs.writeFileSync(
      fd,
      JSON.stringify({ pid: process.pid, birth: processBirth(process.pid), token, started: Date.now() }),
    );
    fs.closeSync(fd);
    return () => {
      try {
        if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.unlinkSync(file);
      } catch {}
    };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let stale = false,
      old;
    try {
      old = fs.readFileSync(file, 'utf8');
      const held = JSON.parse(old);
      try {
        process.kill(held.pid, 0);
      } catch (e) {
        if (e.code === 'ESRCH') stale = true;
      }
      if (!stale && held.birth) {
        const live = processBirth(held.pid);
        if (live && live !== held.birth) stale = true;
      }
      if (!held.birth && Date.now() - fs.statSync(file).mtimeMs > 3600000) stale = true;
    } catch {
      try {
        stale = Date.now() - fs.statSync(file).mtimeMs > 3600000;
      } catch {}
    }
    if (stale && fs.readFileSync(file, 'utf8') === old) {
      fs.unlinkSync(file);
      return lockContext(context);
    }
    return null;
  }
}
async function waitForContextLock(
  context,
  {
    timeoutMs = 600000,
    pollMs = 1000,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    lock = lockContext,
  } = {},
) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const release = await lock(context);
    if (release) return release;
    const remaining = deadline - now();
    if (remaining <= 0) throw Error('worktree-index-lock-timeout');
    await sleep(Math.min(pollMs, remaining));
  }
}

function runIndex(tool, context, initialize = false) {
  const executable = path.join(
    process.env.BRIEF_INDEX_TOOL_BIN || path.join(os.homedir(), '.local/share/brief-dev/bin'),
    tool === 'repowise' ? 'repowise.exe' : 'jcodemunch-mcp.exe',
  );
  const args =
    tool === 'repowise'
      ? initialize
        ? [
            'init',
            '--yes',
            '--no-prose',
            '--no-claude-md',
            '--no-agents',
            '--no-codex',
            '--no-distill-hook',
            '--no-editor-setup',
          ]
        : ['update', '--working-tree']
      : ['index', context.root];
  const r = spawnSync(executable, args, {
    cwd: context.root,
    encoding: 'utf8',
    env: {
      ...process.env,
      JCODEMUNCH_MAX_FOLDER_FILES: '10000',
      JCODEMUNCH_SHARE_SAVINGS: 'false',
      REPOWISE_TELEMETRY: 'false',
    },
    windowsHide: true,
    shell: false,
    timeout: 1200000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) throw Error('index-command-failed');
  return r.stdout;
}
function installHooks(context, script, pwsh) {
  const configured = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
    cwd: context.root,
    encoding: 'utf8',
    windowsHide: true,
  });
  const hooks =
    configured.status === 0
      ? path.resolve(context.root, configured.stdout.trim())
      : path.join(context.commonDir, 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  for (const name of ['post-merge', 'post-checkout', 'post-rewrite', 'post-commit']) {
    const file = path.join(hooks, name);
    fs.writeFileSync(file, mergeHook(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', name, script, pwsh));
  }
}
module.exports = {
  resolveWorktree,
  mergeHook,
  refreshIndexes,
  runIndex,
  installHooks,
  lockContext,
  waitForContextLock,
};

if (require.main === module) {
  const mode = process.argv[2],
    root = process.argv[3] || process.cwd();
  const lock = process.argv.includes('--wait') && mode !== '--hook' ? waitForContextLock : lockContext;
  (async () => {
    let context = resolveWorktree(root),
      result;
    const pending = path.join(context.gitDir, 'brief-index-refresh.pending');
    do {
      if (fs.existsSync(pending)) fs.unlinkSync(pending);
      const startHead = context.head;
      result = await refreshIndexes(context, {
        lock,
        queue: async () => fs.writeFileSync(pending, 'queued'),
        run: (tool, c) =>
          runIndex(
            tool,
            c,
            mode === '--init' && tool === 'repowise' && !fs.existsSync(path.join(c.root, '.repowise/state.json')),
          ),
      });
      if (result.code === 'queued') break;
      context = resolveWorktree(root);
      if (context.head !== startHead) fs.writeFileSync(pending, 'head-changed');
      if (result.ok && !fs.existsSync(pending)) {
        const file = path.join(context.gitDir, 'brief-readiness.json');
        let previous = {};
        try {
          previous = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {}
        fs.writeFileSync(
          file,
          JSON.stringify(
            {
              ...previous,
              root: context.root,
              head: context.head,
              at: new Date().toISOString(),
              stages: { ...previous.stages, index: true },
            },
            null,
            2,
          ),
        );
      }
    } while (result.ok && fs.existsSync(pending));
    const log = path.join(context.gitDir, 'brief-index-refresh.log');
    if (fs.existsSync(log) && fs.statSync(log).size > 524288) {
      if (fs.existsSync(log + '.previous')) fs.unlinkSync(log + '.previous');
      fs.renameSync(log, log + '.previous');
    }
    fs.appendFileSync(log, JSON.stringify({ ...result, head: context.head, at: new Date().toISOString() }) + '\n');
    console.log(JSON.stringify(result));
    process.exitCode = mode === '--hook' || (result.ok && result.code !== 'queued') ? 0 : 2;
  })().catch(() => {
    console.error('index-refresh-failed');
    process.exitCode = mode === '--hook' ? 0 : 2;
  });
}
