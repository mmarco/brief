import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildShardPlan } from '../scripts/e2e-shard-plan.mjs';
import { validateShardSet } from '../scripts/merge-e2e-shards.mjs';

const REVISION = 'a'.repeat(40);
const PLAN = buildShardPlan(['e2e/a.spec.ts', 'e2e/b.spec.ts'], 2);
const ENVIRONMENT = { platform: 'win32', arch: 'arm64', node: 'v24', playwright: '1.59.1' };

function zip(name = 'report.json'): Buffer {
  const file = Buffer.from(name);
  const content = Buffer.from('{}');
  const local = Buffer.alloc(30 + file.length + content.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(file.length, 26);
  file.copy(local, 30);
  content.copy(local, 30 + file.length);
  const central = Buffer.alloc(46 + file.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(file.length, 28);
  file.copy(central, 46);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

function withShards(
  run: (dirs: string[], mutate: (index: number, patch: Record<string, unknown>) => void) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), 'brief-shards-'));
  const dirs = [join(root, 'one'), join(root, 'two')];
  try {
    for (const [offset, dir] of dirs.entries()) {
      mkdirSync(dir);
      const bytes = zip();
      const file = `shard-${offset + 1}-of-2.zip`;
      writeFileSync(join(dir, file), bytes);
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          schemaVersion: 1,
          runId: 'candidate',
          revision: REVISION,
          environment: ENVIRONMENT,
          plan: PLAN,
          shard: { index: offset + 1, count: 2, files: PLAN.assignments[offset] },
          outcome: { status: 'passed', exitCode: 0 },
          blob: { file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
        }),
      );
    }
    const mutate = (index: number, patch: Record<string, unknown>): void => {
      const path = join(dirs[index]!, 'manifest.json');
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...patch }));
    };
    run(dirs, mutate);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('accepts exactly one successful, matching artifact per planned shard', () => {
  withShards((dirs) => {
    expect(validateShardSet(dirs, { runId: 'candidate', revision: REVISION, inventory: PLAN.inventory }).blobs).toEqual(
      [join(dirs[0]!, 'shard-1-of-2.zip'), join(dirs[1]!, 'shard-2-of-2.zip')],
    );
  });
});

it('refuses a matching shard set that omits a file from the current gate listing', () => {
  withShards((dirs) => {
    expect(() =>
      validateShardSet(dirs, {
        runId: 'candidate',
        revision: REVISION,
        inventory: [...PLAN.inventory, 'e2e/new.spec.ts'],
      }),
    ).toThrow(/inventory|coverage/i);
  });
});

it('rejects missing, duplicate, failed and extra shard evidence', () => {
  withShards((dirs, mutate) => {
    expect(() => validateShardSet([dirs[0]!], { runId: 'candidate', revision: REVISION })).toThrow(/missing|complete/i);
    expect(() => validateShardSet([dirs[0]!, dirs[0]!], { runId: 'candidate', revision: REVISION })).toThrow(
      /duplicate/i,
    );
    mutate(1, { outcome: { status: 'failed', exitCode: 1 } });
    expect(() => validateShardSet(dirs, { runId: 'candidate', revision: REVISION })).toThrow(/failed/i);
    mutate(1, { outcome: { status: 'passed', exitCode: 0 } });
    expect(() => validateShardSet([...dirs, dirs[0]!], { runId: 'candidate', revision: REVISION })).toThrow(
      /duplicate|extra/i,
    );
  });
});

it('rejects mixed candidate, environment, total and plan before merging', () => {
  withShards((dirs, mutate) => {
    for (const patch of [
      { revision: 'b'.repeat(40) },
      { environment: { ...ENVIRONMENT, platform: 'darwin' } },
      { shard: { index: 2, count: 3, files: PLAN.assignments[1] } },
      { plan: { ...PLAN, hash: 'b'.repeat(64) } },
    ]) {
      const path = join(dirs[1]!, 'manifest.json');
      const original = readFileSync(path);
      mutate(1, patch);
      expect(() => validateShardSet(dirs, { runId: 'candidate', revision: REVISION })).toThrow();
      writeFileSync(path, original);
    }
  });
});

it('requires a recorded runner environment', () => {
  withShards((dirs, mutate) => {
    mutate(0, { environment: null });
    mutate(1, { environment: null });
    expect(() => validateShardSet(dirs, { runId: 'candidate', revision: REVISION })).toThrow(/environment/i);
  });
});

it('rejects modified blobs, escaping blob paths and unsafe ZIP entries', () => {
  withShards((dirs, mutate) => {
    const path = join(dirs[0]!, 'shard-1-of-2.zip');
    const original = readFileSync(path);
    writeFileSync(path, Buffer.concat([original, Buffer.from('tampered')]));
    expect(() => validateShardSet(dirs, { runId: 'candidate', revision: REVISION })).toThrow(/digest|size|blob/i);
    writeFileSync(path, original);
    mutate(0, {
      blob: {
        file: '../outside.zip',
        size: original.length,
        sha256: createHash('sha256').update(original).digest('hex'),
      },
    });
    expect(() => validateShardSet(dirs, { runId: 'candidate', revision: REVISION })).toThrow(/path|file/i);
    const unsafe = zip('../escape.json');
    writeFileSync(path, unsafe);
    mutate(0, {
      blob: {
        file: 'shard-1-of-2.zip',
        size: unsafe.length,
        sha256: createHash('sha256').update(unsafe).digest('hex'),
      },
    });
    expect(() => validateShardSet(dirs, { runId: 'candidate', revision: REVISION })).toThrow(/zip|entry|path/i);
  });
});
