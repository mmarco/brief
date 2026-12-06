import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { selectArtifact } = require('../scripts/windows/helper-artifact.cjs') as {
  selectArtifact: (
    lock: Record<string, unknown>,
    target: { platform: string; arch: string },
  ) => Record<string, unknown>;
};
const read = (name: string) =>
  JSON.parse(readFileSync(new URL('../' + name + '.lock.json', import.meta.url), 'utf8')) as Record<string, unknown>;
for (const name of ['gog', 'wacli', 'slacrawl']) {
  it('selects only the verified Windows ARM64 ' + name + ' bytes and binds the target', () => {
    const result = selectArtifact(read(name), { platform: 'win32', arch: 'arm64' });
    expect(result).toMatchObject({ available: true, platform: 'win32', arch: 'arm64', target: 'win32-arm64' });
    expect(result.executable).toMatch(/\.exe$/);
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.executableSha256).toMatch(/^[a-f0-9]{64}$/);
  });
  for (const arch of ['arm64', 'x64']) {
    it('keeps the existing Mac ' + name + ' pin on ' + arch, () => {
      const lock = read(name),
        entry = (lock.artifacts as Record<string, Record<string, unknown>> | undefined)?.['darwin-' + arch] ?? lock;
      expect(selectArtifact(lock, { platform: 'darwin', arch })).toMatchObject({
        available: true,
        url: entry.url,
        sha256: entry.sha256,
      });
    });
  }
  it('refuses unpinned or wrong-target Windows ' + name + ' inputs', () => {
    const lock = read(name),
      entries = lock.artifacts as Record<string, Record<string, unknown>>;
    expect(selectArtifact({ ...lock, artifacts: {} }, { platform: 'win32', arch: 'arm64' })).toMatchObject({
      available: false,
      reason: 'helper-target-unpinned',
    });
    expect(
      selectArtifact(
        { ...lock, artifacts: { 'win32-arm64': { ...entries['win32-arm64'], sha256: '', archiveSha256: '' } } },
        { platform: 'win32', arch: 'arm64' },
      ),
    ).toMatchObject({ available: false, reason: 'helper-archive-unpinned' });
    expect(
      selectArtifact(
        { ...lock, artifacts: { 'win32-arm64': { ...entries['win32-arm64'], target: 'win32-x64' } } },
        { platform: 'win32', arch: 'arm64' },
      ),
    ).toMatchObject({ available: false, reason: 'helper-target-mismatch' });
  });
}
