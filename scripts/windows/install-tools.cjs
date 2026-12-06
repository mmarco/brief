async function applyInstalls(actions, io) {
  const result = { completed: [], blocked: [], failed: [], restartNeeded: false, exitCode: 0 };
  for (const action of actions) {
    try {
      if (!(await io.verified(action))) {
        await io.install(action);
        if (!(await io.verified(action)))
          throw Object.assign(new Error('verification-failed'), { code: 'verification-failed' });
        await io.save(action);
      }
      result.completed.push(action.id);
    } catch (error) {
      if (error.code === 'restart-required') {
        result.blocked.push({ id: action.id, code: error.code });
        result.restartNeeded = true;
        result.exitCode = 3;
      } else {
        result.failed.push({ id: action.id, code: error.code || 'install-failed' });
        result.exitCode = 1;
      }
      break;
    }
  }
  return result;
}
function mergePath(existing, additions) {
  const old = existing.split(';').filter(Boolean);
  const seen = new Set(old.map((p) => p.replace(/[\\/]+$/, '').toLowerCase()));
  const fresh = [];
  for (const item of additions) {
    const key = item.replace(/[\\/]+$/, '').toLowerCase();
    if (!seen.has(key)) {
      fresh.push(item);
      seen.add(key);
    }
  }
  return [...fresh, ...old].join(';');
}
module.exports = { applyInstalls, mergePath };

if (require.main === module) {
  const fs = require('node:fs'),
    path = require('node:path'),
    { spawnSync } = require('node:child_process');
  const { nativeProbe } = require('./tooling.cjs');
  const [manifest, stateRoot, pwsh] = process.argv.slice(2);
  const lock = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const verified = async (a) => {
    const r = nativeProbe(a, stateRoot);
    return (
      !!r &&
      r.version === a.version &&
      (a.arch === 'any' || r.arch === a.arch || (r.fallback && r.arch === a.fallback?.architecture))
    );
  };
  applyInstalls(
    lock.tools.filter((t) => !t.providedBy),
    {
      verified,
      install: async (a) => {
        const fallback = a.id === 'python' && a.fallback;
        const script = path.join(__dirname, fallback ? 'install-python-fallback.ps1' : 'install-artifact.ps1');
        const args = [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          script,
          '-ManifestPath',
          manifest,
          '-StateRoot',
          stateRoot,
          ...(fallback ? [] : ['-Id', a.id]),
        ];
        const r = spawnSync(pwsh, args, { encoding: 'utf8', windowsHide: true, shell: false });
        if (r.stdout) process.stdout.write(r.stdout);
        if (r.status !== 0)
          throw Object.assign(Error('install-failed'), {
            code: r.status === 3 ? 'restart-required' : 'install-failed',
          });
      },
      save: async (a) => {
        fs.writeFileSync(
          path.join(stateRoot, 'last-tool-install.json'),
          JSON.stringify({ id: a.id, version: a.version, at: new Date().toISOString() }),
        );
      },
    },
  ).then((r) => {
    console.log(JSON.stringify(r));
    process.exitCode = r.exitCode;
  });
}
