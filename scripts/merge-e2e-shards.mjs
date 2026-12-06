import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { committedRevision, listGateInventory } from './run-e2e-shard.mjs';
import { filesFromPlaywrightList } from './e2e-shard-plan.mjs';

const SHA256 = /^[0-9a-f]{64}$/;
const REVISION = /^[0-9a-f]{40}$/;
const CLI = fileURLToPath(new URL('../node_modules/playwright/cli.js', import.meta.url));

function reportCases(report, completed) {
  if (!Array.isArray(report?.suites) || report.errors?.length) throw Error('Invalid gate case report');
  const found = new Map();
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        if (test.projectName !== 'gate') {
          if (completed) throw Error('Unexpected project in shard report');
          continue;
        }
        if (typeof spec.id !== 'string' || !spec.id || found.has(spec.id))
          throw Error('Missing or duplicate gate case');
        if (
          completed &&
          (!['expected', 'skipped'].includes(test.status) ||
            test.results?.length !== 1 ||
            ['interrupted', 'timedOut'].includes(test.results[0]?.status))
        )
          throw Error('Unfinished, failed or repeated gate case');
        const file = String(spec.file ?? suite.file ?? '').replaceAll('\\', '/');
        found.set(spec.id, { id: spec.id, file: file.startsWith('e2e/') ? file : `e2e/${file}` });
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  report.suites.forEach(visit);
  if (!found.size) throw Error('Empty gate case inventory');
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Check actual Playwright outcomes, not a manifest's claims about what ran. */
export function validateReportCoverage(report, listing, files) {
  const expected = reportCases(listing, false).filter((test) => files.includes(test.file));
  const actual = reportCases(report, true);
  if (!expected.length || JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error('Shard case coverage differs from the current gate inventory');
}

function inspectBlob(blob, listing, files) {
  const owner = mkdtempSync(join(tmpdir(), 'brief-e2e-blob-check-'));
  try {
    copyFileSync(blob, join(owner, 'report.zip'));
    const output = join(owner, 'report.json');
    const result = spawnSync(process.execPath, [CLI, 'merge-reports', '--reporter=json', owner], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: output },
    });
    if (result.error || result.status !== 0) throw Error('Cannot decode Playwright shard case report');
    validateReportCoverage(JSON.parse(readFileSync(output, 'utf8')), listing, files);
  } finally {
    rmSync(owner, { recursive: true, force: true });
  }
}

/** @param {Buffer} bytes */
export function validateZip(bytes) {
  if (bytes.length < 22) throw Error('Invalid ZIP: too short');
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) {
      end = at;
      break;
    }
  }
  if (end < 0) throw Error('Invalid ZIP end record');
  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  const offset = bytes.readUInt32LE(end + 16);
  if (!count || count === 0xffff || size === 0xffffffff || offset === 0xffffffff || offset + size !== end)
    throw Error('Invalid or unsupported ZIP directory');
  let cursor = offset;
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw Error('Invalid ZIP entry');
    const flags = bytes.readUInt16LE(cursor + 8);
    const compressed = bytes.readUInt32LE(cursor + 20);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const disk = bytes.readUInt16LE(cursor + 34);
    const local = bytes.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (!nameLength || next > end || disk || flags & 1) throw Error('Invalid ZIP entry');
    const name = bytes.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (
      name.startsWith('/') ||
      name.includes('\\') ||
      name.split('/').some((part) => !part || part === '.' || part === '..') ||
      /^[A-Za-z]:/.test(name) ||
      seen.has(name)
    )
      throw Error(`Unsafe ZIP entry path: ${name}`);
    seen.add(name);
    if (local + 30 > offset || bytes.readUInt32LE(local) !== 0x04034b50) throw Error('Invalid ZIP local entry');
    const localNameLength = bytes.readUInt16LE(local + 26);
    const localExtraLength = bytes.readUInt16LE(local + 28);
    const data = local + 30 + localNameLength + localExtraLength;
    if (bytes.toString('utf8', local + 30, local + 30 + localNameLength) !== name || data + compressed > offset)
      throw Error('Invalid ZIP local data');
    cursor = next;
  }
  if (cursor !== end) throw Error('Invalid ZIP directory length');
}

/** @param {string[]} directories @param {{runId: string, revision: string, inventory?: string[]}} expected */
export function validateShardSet(directories, expected) {
  if (!Array.isArray(directories) || !directories.length || !expected || !REVISION.test(expected.revision))
    throw Error('Provide shard directories and an expected revision');
  const shards = new Map();
  let common;
  for (const directory of directories) {
    const dir = resolve(directory);
    if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) throw Error('Shard directory must be real');
    const manifestPath = join(dir, 'manifest.json');
    if (!lstatSync(manifestPath).isFile() || lstatSync(manifestPath).isSymbolicLink())
      throw Error('Invalid manifest file');
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (
      m.schemaVersion !== 1 ||
      m.runId !== expected.runId ||
      m.revision !== expected.revision ||
      !REVISION.test(m.revision)
    )
      throw Error('Shard run or revision mismatch');
    if (
      !m.environment ||
      !['platform', 'arch', 'node', 'playwright'].every(
        (key) => typeof m.environment[key] === 'string' && m.environment[key].length > 0,
      )
    )
      throw Error('Missing shard runner environment');
    if (
      !m.plan ||
      !Array.isArray(m.plan.inventory) ||
      !Array.isArray(m.plan.assignments) ||
      !Array.isArray(m.plan.loads) ||
      !SHA256.test(m.plan.hash)
    )
      throw Error('Invalid shard plan');
    const { hash, ...body } = m.plan;
    if (createHash('sha256').update(JSON.stringify(body)).digest('hex') !== hash)
      throw Error('Shard plan digest mismatch');
    const { index, count, files } = m.shard ?? {};
    if (
      !Number.isSafeInteger(index) ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      index < 1 ||
      index > count ||
      count !== m.plan.assignments.length ||
      JSON.stringify(files) !== JSON.stringify(m.plan.assignments[index - 1])
    )
      throw Error('Shard identity or total differs from plan');
    if (shards.has(index)) throw Error(`Duplicate shard ${index}`);
    if (!m.outcome || m.outcome.status !== 'passed' || m.outcome.exitCode !== 0) throw Error(`Shard ${index} failed`);
    if (
      !m.blob ||
      m.blob.file !== `shard-${index}-of-${count}.zip` ||
      basename(m.blob.file) !== m.blob.file ||
      !SHA256.test(m.blob.sha256)
    )
      throw Error('Invalid blob file path or digest');
    const blob = join(dir, m.blob.file);
    if (!lstatSync(blob).isFile() || lstatSync(blob).isSymbolicLink()) throw Error('Invalid blob file');
    const bytes = readFileSync(blob);
    if (bytes.length !== m.blob.size || createHash('sha256').update(bytes).digest('hex') !== m.blob.sha256)
      throw Error('Blob size or digest mismatch');
    validateZip(bytes);
    const identity = JSON.stringify({ revision: m.revision, environment: m.environment, plan: m.plan, runId: m.runId });
    if (common && identity !== common) throw Error('Mixed shard candidate, environment or plan');
    common = identity;
    shards.set(index, blob);
  }
  const plan = JSON.parse(common).plan;
  if (shards.size !== plan.assignments.length) throw Error('Missing shards: collection is incomplete');
  const assigned = plan.assignments.flat();
  if (
    new Set(assigned).size !== assigned.length ||
    JSON.stringify([...assigned].sort()) !== JSON.stringify(plan.inventory)
  )
    throw Error('Shard plan does not cover exact inventory');
  if (expected.inventory && JSON.stringify([...expected.inventory].sort()) !== JSON.stringify(plan.inventory))
    throw Error('Shard inventory differs from current gate listing');
  return { blobs: [...shards].sort(([a], [b]) => a - b).map(([, blob]) => blob), plan };
}

/** @param {string[]} args */
export function main(args = process.argv.slice(2)) {
  if (process.env.BRIEF_MANUSCRIPT_PROFILE) throw Error('Fixture shard collection refuses private snapshot evidence');
  const option = args.find((arg) => arg.startsWith('--run-id='));
  const runId = option?.slice(9);
  const directories = args.filter((arg) => arg !== option);
  if (!runId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(runId) || directories.some((arg) => arg.startsWith('-')))
    throw Error('Usage: merge-e2e-shards --run-id=ID SHARD_DIRECTORY ...');
  const root = process.cwd();
  const revision = committedRevision(root);
  const listing = listGateInventory(root);
  const inventory = filesFromPlaywrightList(listing);
  const { blobs, plan } = validateShardSet(directories, { runId, revision, inventory });
  for (const [index, blob] of blobs.entries()) inspectBlob(blob, listing, plan.assignments[index]);
  const destination = resolve(root, '.gstack/qa-reports/e2e-shards', runId, 'merged');
  mkdirSync(dirname(destination), { recursive: true });
  mkdirSync(destination);
  const input = join(destination, 'blobs');
  mkdirSync(input);
  for (const [index, blob] of blobs.entries()) copyFileSync(blob, join(input, `shard-${index + 1}.zip`));
  const result = spawnSync(process.execPath, [CLI, 'merge-reports', '--reporter=html', input], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, PLAYWRIGHT_HTML_OUTPUT_DIR: join(destination, 'report') },
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
