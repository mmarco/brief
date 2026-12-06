import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { runInNewContext } from 'node:vm';
const entry = fileURLToPath(new URL('../scripts/install-helper.cjs', import.meta.url));
for (const name of ['gog', 'wacli', 'slacrawl']) {
  it('routes Windows ' + name + ' through the native verified installer', async () => {
    const calls: Record<string, unknown>[] = [];
    const module = { exports: {} as { install?: (name: string) => Promise<void> } };
    const nativeRequire = createRequire(entry);
    runInNewContext(
      readFileSync(entry, 'utf8') + '\nmodule.exports.install=installOne;',
      {
        module,
        __filename: entry,
        __dirname: dirname(entry),
        require: (id: string) =>
          id === './windows/helper-install.cjs'
            ? {
                installWindowsHelper: async (options: Record<string, unknown>) => {
                  calls.push(options);
                  return { executable: 'verified-helper.exe' };
                },
              }
            : nativeRequire(id),
        process: { platform: 'win32', arch: 'arm64', env: {} },
        console: { log() {}, warn() {} },
      },
      { filename: entry },
    );
    await module.exports.install!(name);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name, root: dirname(dirname(entry)) });
  });
}
