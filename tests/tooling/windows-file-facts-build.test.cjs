const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  { createHash } = require('node:crypto');
const { buildFileFacts, ensurePinnedHeaders } = require('../../scripts/windows/file-facts-build.cjs');
const repo = path.resolve(__dirname, '../..'),
  win = process.platform === 'win32' && process.arch === 'arm64';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function fixture(t, link = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-file-facts-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = path.join(root, 'src/native/windows-file-facts');
  fs.cpSync(path.join(repo, 'src/native/windows-file-facts'), dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'resources'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.copyFileSync(
    path.join(repo, 'resources/windows-file-facts.lock.json'),
    path.join(root, 'resources/windows-file-facts.lock.json'),
  );
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ packages: { 'src/native/windows-file-facts': { version: '1.0.0' } } }),
  );
  if (link) fs.symlinkSync(dir, path.join(root, 'node_modules/brief-windows-file-facts'), 'junction');
  const pin = JSON.parse(fs.readFileSync(path.join(root, 'resources/windows-file-facts.lock.json')));
  const headersKey = sha(Buffer.from(JSON.stringify(pin.headers)));
  const headers = path.join('node_modules/.cache/brief-file-facts/headers', headersKey);
  const sourceHeaders = await ensurePinnedHeaders({ root: repo, pin });
  fs.cpSync(sourceHeaders, path.join(root, headers), { recursive: true });
  return { root, dir, output: path.join(dir, 'build/file-facts.node'), stamp: path.join(dir, 'build/provenance.json') };
}
test('Mac does not resolve a Windows native file package or compiler', async () => {
  assert.deepEqual(await buildFileFacts({ root: 'Z:/absent', platform: 'darwin', arch: 'arm64' }), {
    status: 'not-applicable',
  });
});
test('a cached native file binding cannot hide a missing optional package link', { skip: !win }, async (t) => {
  const f = await fixture(t, false),
    before = fs.readFileSync(f.output);
  await assert.rejects(buildFileFacts({ root: f.root }), /file-facts-package-link/);
  assert.deepEqual(fs.readFileSync(f.output), before);
});
test(
  'native file facts reproduce across roots and preserve the last binary on a compiler failure',
  { skip: !win },
  async (t) => {
    const a = await fixture(t),
      b = await fixture(t);
    fs.unlinkSync(a.stamp);
    fs.unlinkSync(b.stamp);
    const first = await buildFileFacts({ root: a.root }),
      second = await buildFileFacts({ root: b.root });
    assert.equal(first.status, 'built');
    assert.equal(second.status, 'built');
    assert.equal(first.output.sha256, second.output.sha256);
    assert.equal((await buildFileFacts({ root: a.root })).status, 'current');
    const bytes = fs.readFileSync(a.output),
      stamp = fs.readFileSync(a.stamp);
    fs.appendFileSync(path.join(a.dir, 'facts.cc'), '\n#error owned_native_compile_refusal\n');
    await assert.rejects(buildFileFacts({ root: a.root }), /file-facts-compile-failed/);
    assert.deepEqual(fs.readFileSync(a.output), bytes);
    assert.deepEqual(fs.readFileSync(a.stamp), stamp);
  },
);
test(
  'an uncached bad header pin fails offline without replacing a verified native binary',
  { skip: !win },
  async (t) => {
    const f = await fixture(t),
      before = fs.readFileSync(f.output),
      pinFile = path.join(f.root, 'resources/windows-file-facts.lock.json');
    const pin = JSON.parse(fs.readFileSync(pinFile));
    pin.headers.files['node_api.h'] = '0'.repeat(64);
    fs.writeFileSync(pinFile, JSON.stringify(pin));
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      throw Error('owned offline header refusal');
    };
    try {
      await assert.rejects(buildFileFacts({ root: f.root }), /owned offline header refusal/);
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual(fs.readFileSync(f.output), before);
  },
);
