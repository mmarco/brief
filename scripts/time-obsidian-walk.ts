/**
 * Time an Obsidian check's stat-only walk and comparison (add-obsidian-source
 * D95) on a vault folder, or on a synthetic vault of N files it creates under
 * a temp folder. Reads nothing but file metadata; prints aggregates only.
 *
 *   npx vite-node scripts/time-obsidian-walk.ts -- --synthetic 100000
 *   npx vite-node scripts/time-obsidian-walk.ts -- --vault "/path/to/vault"
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeObsidianFs } from '../src/connectors/obsidian/fs';
import { walkVault } from '../src/connectors/obsidian/walk';
import { compareWalk, type StoredFile } from '../src/connectors/obsidian/compare';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const synthetic = flag('--synthetic');
let root = flag('--vault');
let temp: string | undefined;
if (synthetic) {
  temp = mkdtempSync(join(tmpdir(), 'brief-obsidian-timing-'));
  root = join(temp, 'vault');
  const n = Number(synthetic);
  for (let i = 0; i < n; i++) {
    const folder = join(root, `f${Math.floor(i / 200)}`);
    if (i % 200 === 0) mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `note ${i}.md`), `# Note ${i}\n\nSynthetic text ${i}.`);
  }
}
if (!root) throw new Error('--vault <path> or --synthetic <n>');
const times = (label: string, runs: number[]): string => {
  const s = [...runs].sort((a, b) => a - b);
  return `${label}: median ${s[Math.floor(s.length / 2)]!.toFixed(1)} ms, min ${s[0]!.toFixed(1)}, max ${s.at(-1)!.toFixed(1)} (${runs.length} runs)`;
};
const walks: number[] = [],
  compares: number[] = [];
let files = 0,
  notes = 0;
for (let r = 0; r < 7; r++) {
  const t0 = performance.now();
  const walk = walkVault(root, nodeObsidianFs);
  const t1 = performance.now();
  const stored = new Map<string, StoredFile>(
    walk.entries.map((e) => [
      e.path,
      {
        path: e.path,
        kind: 'note',
        inode: e.inode,
        size: e.size,
        mtimeNs: e.mtimeNs,
        ctimeNs: e.ctimeNs,
        sha256: null,
        state: 'ok',
        excluded: false,
        nativeKey: null,
      },
    ]),
  );
  const t2 = performance.now();
  const result = compareWalk(walk.entries, stored);
  const t3 = performance.now();
  if (r > 0) {
    walks.push(t1 - t0);
    compares.push(t3 - t2);
  }
  files = walk.entries.length;
  notes = walk.entries.filter((e) => /\.md$/i.test(e.path)).length;
  if (result.changed.length || result.added.length) throw new Error('unexpected changes');
}
console.log(`files ${files}, notes ${notes}`);
console.log(times('walk (lstat every file)', walks));
console.log(times('compare with the stored list', compares));
if (temp) rmSync(temp, { recursive: true, force: true });
