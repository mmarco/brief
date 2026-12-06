import { createRequire } from 'node:module';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const require = createRequire(import.meta.url);
export function nativeFileLockExecutable(): string {
  const source = resolve('tests/fixtures/windows-file-lock.c');
  const pin = require('../../resources/sqlite-vec.lock.json');
  const flags = ['/nologo', '/O2', '/MT'];
  const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
  const recipe = hash(
    Buffer.concat([readFileSync(source), Buffer.from(JSON.stringify({ compiler: pin.compiler, flags }))]),
  );
  const cache = resolve('node_modules/.cache/brief-native-file-lock', recipe),
    exe = join(cache, 'file-lock.exe'),
    stamp = join(cache, 'provenance.json');
  const { requireArm64 } = require('../../scripts/windows/native-artifact.cjs');
  if (existsSync(stamp) && existsSync(exe)) {
    const record = JSON.parse(readFileSync(stamp, 'utf8')) as { recipe: string; sha256: string };
    if (record.recipe === recipe && requireArm64(exe).sha256 === record.sha256) return exe;
  }
  mkdirSync(cache, { recursive: true });
  const stage = mkdtempSync(join(cache, 'stage-'));
  try {
    const { compilerEnvironment } = require('../../scripts/windows/sqlite-vec-compile.cjs'),
      { compiler, env } = compilerEnvironment(pin);
    const target = join(stage, 'file-lock.exe');
    const result = spawnSync(
      compiler,
      [
        ...flags,
        source,
        '/Fo' + join(stage, 'file-lock.obj'),
        '/Fe' + target,
        '/link',
        '/MACHINE:ARM64',
        '/Brepro',
        '/INCREMENTAL:NO',
      ],
      { env, cwd: stage, encoding: 'utf8', windowsHide: true, shell: false },
    );
    if (result.error || result.status !== 0)
      throw Error('Native file lock compilation failed: ' + result.stdout + result.stderr);
    const inspected = requireArm64(target);
    renameSync(target, exe);
    writeFileSync(stamp, JSON.stringify({ recipe, sha256: inspected.sha256 }));
    return exe;
  } finally {
    rmSync(stage, { recursive: true, force: true, maxRetries: 5 });
  }
}
