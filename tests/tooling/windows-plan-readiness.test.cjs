const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateSliceReadiness } = require('../../scripts/windows/plan-readiness.cjs');
const head = 'a'.repeat(40);
const fsForFixture = require('node:fs');
function fixture() {
  return {
    indexedHead: head,
    existingOwners: [
      {
        id: 'launch',
        ownerPath: 'scripts/dev-launch.cjs',
        fileSha256: require('node:crypto')
          .createHash('sha256')
          .update(fsForFixture.readFileSync(require('node:path').resolve(__dirname, '../../scripts/dev-launch.cjs')))
          .digest('hex'),
        symbols: [{ id: 'scripts/dev-launch.cjs::launch#function', line: 1, endLine: 1, sourceSha256: 'b'.repeat(64) }],
        symbolIds: ['scripts/dev-launch.cjs::launch#function'],
        indexedHead: head,
        riskCheckedAt: '2026-10-19T15:00:00Z',
        tests: ['tests/dev-launch.test.ts'],
        decision: 'extend',
        evidence: ['index/launch'],
      },
    ],
    artifacts: [
      { id: 'node', role: 'input', status: 'verified', sha256: 'b'.repeat(64) },
      { id: 'helper-arm64', role: 'output', status: 'unverified', sha256: null },
    ],
    helpers: [],
    slices: [
      {
        id: '12',
        state: 'activated',
        owners: ['launch'],
        artifacts: ['node'],
        helpers: [],
        dependsOn: [],
        blockers: [],
        proposedTests: ['tests/windowsLaunch.test.ts'],
      },
    ],
  };
}
test('requires a known slice and exact current owner/test/risk bindings', () => {
  const r = fixture();
  assert.equal(validateSliceReadiness(r, '12').ok, true);
  assert.equal(validateSliceReadiness(r, 'absent').ok, false);
  for (const key of ['ownerPath', 'symbolIds', 'tests', 'riskCheckedAt', 'decision', 'evidence']) {
    const broken = fixture();
    delete broken.existingOwners[0][key];
    assert.equal(validateSliceReadiness(broken, '12').ok, false, key);
  }
  const stale = fixture();
  stale.existingOwners[0].indexedHead = 'c'.repeat(40);
  assert.equal(validateSliceReadiness(stale, '12').ok, false);
});
test('rejects missing, malformed and unverified input checksums', () => {
  for (const patch of [{ sha256: null }, { sha256: 'invented' }, { status: 'unverified' }]) {
    const r = fixture();
    Object.assign(r.artifacts[0], patch);
    assert.equal(validateSliceReadiness(r, '12').ok, false);
  }
});
test('allows future producer output but fences its consumer', () => {
  const r = fixture();
  assert.equal(validateSliceReadiness(r, '12').ok, true);
  r.slices[0].artifacts.push('helper-arm64');
  assert.equal(validateSliceReadiness(r, '12').ok, false);
  Object.assign(r.artifacts[1], { status: 'verified', sha256: 'd'.repeat(64) });
  assert.equal(validateSliceReadiness(r, '12').ok, true);
});
test('refuses missing helper source, recipe, commands or evidence', () => {
  const r = fixture();
  r.slices[0].helpers = ['gog'];
  r.helpers = [
    {
      id: 'gog',
      repository: 'https://example.invalid/gog',
      revision: head,
      buildRecipe: 'go build ./cmd/gog',
      commands: ['--readonly'],
      evidence: ['inspection'],
      sourceVerified: true,
      windowsArm64Artifact: 'helper-arm64',
    },
  ];
  assert.equal(validateSliceReadiness(r, '12').ok, true);
  for (const key of ['repository', 'revision', 'buildRecipe', 'commands', 'evidence']) {
    const broken = structuredClone(r);
    delete broken.helpers[0][key];
    assert.equal(validateSliceReadiness(broken, '12').ok, false, key);
  }
  r.helpers[0].sourceVerified = false;
  assert.equal(validateSliceReadiness(r, '12').ok, false);
});
test('explicit blockers and unresolved bindings prevent activation', () => {
  const r = fixture();
  r.slices[0].blockers = ['private fork unavailable'];
  assert.match(validateSliceReadiness(r, '12').missingEvidence.join(' '), /private fork/);
  r.slices[0].blockers = [];
  r.slices[0].owners.push('missing');
  assert.equal(validateSliceReadiness(r, '12').ok, false);
});
test('unfinished or unknown prerequisites prevent activation', () => {
  const r = fixture();
  r.completedTasks = ['1'];
  r.slices[0].dependsOn = ['10'];
  assert.equal(validateSliceReadiness(r, '12').ok, false);
  r.completedTasks.push('10');
  assert.equal(validateSliceReadiness(r, '12').ok, true);
});
test('actual activation record binds unchanged source and rejects every pending slice', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { createHash } = require('node:crypto');
  const root = path.resolve(__dirname, '../..');
  const r = JSON.parse(fs.readFileSync(path.join(root, 'openspec/changes/add-windows-parity/readiness.json')));
  assert.equal(r.fullReadiness, false);
  assert.equal(r.slices.length, 30);
  assert.ok(r.slices.some((s) => s.state === 'activated'));
  for (const owner of r.existingOwners) {
    const raw = fs.readFileSync(path.join(root, owner.ownerPath));
    const bytes =
      owner.hashEncoding === 'utf8-lf'
        ? Buffer.from(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw).replace(/\r\n/g, '\n'))
        : raw;
    assert.equal(createHash('sha256').update(bytes).digest('hex'), owner.fileSha256, owner.ownerPath);
    assert.ok(owner.symbolIds.every((id) => id.startsWith(owner.ownerPath + '::')));
    assert.ok(
      owner.tests.every((t) => fs.existsSync(path.join(root, t))),
      owner.ownerPath,
    );
  }
  for (const slice of r.slices) {
    const result = validateSliceReadiness(r, slice.id);
    assert.equal(result.ok, slice.state === 'activated', slice.id + ': ' + result.missingEvidence.join('; '));
    assert.deepEqual(slice.missingEvidence, result.missingEvidence);
  }
});
test('activation rejects omitted or empty required artifact bindings', () => {
  for (const value of [undefined, []]) {
    const r = fixture();
    r.slices[0].artifacts = value;
    assert.equal(validateSliceReadiness(r, '12').ok, false);
  }
});
test('activation requires source-qualified IDs matching recorded symbol evidence', () => {
  for (const ids of [
    ['garbage'],
    ['elsewhere.ts::launch#function'],
    ['scripts/dev-launch.cjs::uninspected#function'],
  ]) {
    const r = fixture();
    r.existingOwners[0].symbolIds = ids;
    assert.equal(validateSliceReadiness(r, '12').ok, false, ids.join());
  }
  for (const key of ['symbols', 'fileSha256']) {
    const r = fixture();
    delete r.existingOwners[0][key];
    assert.equal(validateSliceReadiness(r, '12').ok, false, key);
  }
});
test('activation rejects missing test paths and changed owner bytes', () => {
  const missing = fixture();
  missing.existingOwners[0].tests = ['tests/not-an-existing-test.ts'];
  assert.equal(validateSliceReadiness(missing, '12').ok, false);
  const stale = fixture();
  stale.existingOwners[0].fileSha256 = 'c'.repeat(64);
  assert.equal(validateSliceReadiness(stale, '12').ok, false);
});

test('activation verifies local input artifact bytes against their recorded hash', () => {
  const r = fixture();
  r.artifacts[0].path = 'scripts/dev-launch.cjs';
  assert.equal(validateSliceReadiness(r, '12').ok, false);
  r.artifacts[0].sha256 = r.existingOwners[0].fileSha256;
  assert.equal(validateSliceReadiness(r, '12').ok, true);
});

test('explicit UTF-8 LF source pins survive checkout line endings but reject a code change', () => {
  const path = require('node:path'),
    crypto = require('node:crypto');
  const root = path.resolve(__dirname, '../..');
  fsForFixture.mkdirSync(path.join(root, 'test-results'), { recursive: true });
  const directory = fsForFixture.mkdtempSync(path.join(root, 'test-results/brief-source-hash-'));
  const file = path.join(directory, 'owner.ts'),
    relative = path.relative(root, file).split(path.sep).join('/');
  try {
    fsForFixture.writeFileSync(file, 'export const value = 1;\r\n');
    const r = fixture(),
      owner = r.existingOwners[0];
    owner.ownerPath = relative;
    owner.hashEncoding = 'utf8-lf';
    owner.fileSha256 = crypto.createHash('sha256').update('export const value = 1;\n').digest('hex');
    owner.symbolIds = [relative + '::value#constant'];
    owner.symbols = [{ id: owner.symbolIds[0], line: 1, endLine: 1, sourceSha256: owner.fileSha256 }];
    assert.equal(validateSliceReadiness(r, '12').ok, true);
    fsForFixture.writeFileSync(file, 'export const value = 1;\n');
    assert.equal(validateSliceReadiness(r, '12').ok, true);
    fsForFixture.writeFileSync(file, 'export const value = 2;\n');
    assert.equal(validateSliceReadiness(r, '12').ok, false);
  } finally {
    assert.equal(path.dirname(directory), path.join(root, 'test-results'));
    assert.ok(path.basename(directory).startsWith('brief-source-hash-'));
    fsForFixture.rmSync(directory, { recursive: true, force: true });
  }
});
