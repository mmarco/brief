const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('fs'),
  os = require('os'),
  path = require('path');
const { publishFile } = require('../../scripts/windows/publish-runtime.cjs');
test('failed runtime replacement leaves complete previous bytes visible', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-runtime-')),
    source = path.join(root, 'source'),
    dest = path.join(root, 'runtime');
  fs.writeFileSync(source, 'new complete file');
  fs.writeFileSync(dest, 'old complete file');
  assert.throws(() =>
    publishFile(source, dest, {
      ...fs,
      renameSync: (from, to) => {
        assert.equal(fs.readFileSync(to, 'utf8'), 'old complete file');
        assert.equal(fs.readFileSync(from, 'utf8'), 'new complete file');
        throw Error('sharing violation');
      },
    }),
  );
  assert.equal(fs.readFileSync(dest, 'utf8'), 'old complete file');
  publishFile(source, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'new complete file');
});
