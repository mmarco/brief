import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { runInNewContext } from 'node:vm';

const entry = fileURLToPath(new URL('../scripts/install-helper.cjs', import.meta.url));
function resolveFor(name: string, platform: string, arch: string, lock: Record<string, unknown>) {
  const module = { exports: {} as { select?: (name: string, lock: Record<string, unknown>) => unknown } };
  runInNewContext(
    readFileSync(entry, 'utf8') + '\nmodule.exports.select=resolveArtifact;',
    {
      module,
      require: createRequire(entry),
      __filename: entry,
      __dirname: dirname(entry),
      process: { platform, arch, env: {} },
      console: { log() {}, warn() {} },
    },
    { filename: entry },
  );
  return module.exports.select!(name, lock);
}
for (const name of ['gog', 'wacli', 'slacrawl']) {
  const lock = JSON.parse(readFileSync(new URL('../' + name + '.lock.json', import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >;
  for (const arch of ['arm64', 'x64']) {
    it(
      'retains the existing Mac trust anchor for ' + name + ' on ' + arch + ' when a Windows artifact is present',
      () => {
        const target =
          (lock.artifacts as Record<string, Record<string, unknown>> | undefined)?.['darwin-' + arch] ?? lock;
        expect(resolveFor(name, 'darwin', arch, lock)).toEqual({ url: target.url, sha256: target.sha256 });
      },
    );
  }
  it('never falls back to Mac bytes for a missing Windows ' + name + ' artifact', () => {
    expect(resolveFor(name, 'win32', 'arm64', { ...lock, artifacts: {} })).toBeNull();
  });
}
