import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { runInNewContext } from 'node:vm';
const entry = fileURLToPath(new URL('../scripts/reader-media-resources.cjs', import.meta.url));
it('delegates Windows media to the same verified resource promotion owner', async () => {
  const calls: unknown[] = [];
  const module = { exports: {} as { installReaderMedia: (options: unknown) => Promise<void> } };
  const nativeRequire = createRequire(entry);
  runInNewContext(readFileSync(entry, 'utf8'), {
    module,
    __dirname: dirname(entry),
    require: (id: string) =>
      id === './windows/helper-install.cjs'
        ? {
            installWindowsMedia: async (options: unknown) => {
              calls.push(options);
            },
          }
        : nativeRequire(id),
    process: { platform: 'win32', arch: 'arm64', env: {} },
    console,
  });
  const lock = JSON.parse(readFileSync(new URL('../reader-media.lock.json', import.meta.url), 'utf8'));
  const options = { root: 'owned-test-root', lock, log() {} };
  await module.exports.installReaderMedia(options);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ root: options.root, lock });
});
