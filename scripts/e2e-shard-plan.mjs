import { createHash } from 'node:crypto';

const SPEC = /^e2e\/[a-zA-Z0-9_./-]+\.spec\.ts$/;

/** @param {unknown} value */
export function filesFromPlaywrightList(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.suites)) throw Error('Invalid Playwright list');
  if (Array.isArray(value.errors) && value.errors.length)
    throw Error('Playwright gate list contains collection errors');
  const files = new Set();
  /** @param {object} suite */
  function visit(suite) {
    if (
      suite.file &&
      Array.isArray(suite.specs) &&
      suite.specs.some((spec) => Array.isArray(spec.tests) && spec.tests.some((test) => test.projectName === 'gate'))
    ) {
      const file = String(suite.file).replaceAll('\\', '/');
      files.add(file.startsWith('e2e/') ? file : `e2e/${file}`);
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  for (const suite of value.suites) visit(suite);
  if (!files.size) throw Error('Empty Playwright gate inventory');
  return [...files].sort();
}

/** @param {string[]} inventory @param {number} count @param {Record<string, number>} weights */
export function buildShardPlan(inventory, count, weights = {}) {
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid shard count');
  if (!Array.isArray(inventory) || !inventory.length) throw Error('Empty gate inventory');
  if (new Set(inventory).size !== inventory.length) throw Error('Duplicate gate file');
  for (const file of inventory)
    if (typeof file !== 'string' || !SPEC.test(file) || file.includes('..')) throw Error(`Invalid gate file: ${file}`);
  for (const weight of Object.values(weights))
    if (!Number.isFinite(weight) || weight <= 0) throw Error('Invalid file weight');
  const ordered = [...inventory].sort();
  const known = ordered
    .filter((file) => weights[file] !== undefined)
    .map((file) => weights[file])
    .sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weightOf = (file) => weights[file] ?? fallback;
  const assignments = Array.from({ length: count }, () => []);
  const loads = Array.from({ length: count }, () => 0);
  for (const file of [...ordered].sort((a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    let target = 0;
    for (let i = 1; i < count; i++) if (loads[i] < loads[target]) target = i;
    assignments[target].push(file);
    loads[target] += weightOf(file);
  }
  const plan = { version: 1, inventory: ordered, assignments, loads };
  return { ...plan, hash: createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}
