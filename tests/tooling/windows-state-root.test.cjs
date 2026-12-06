const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path');
const { defaultStateRoot } = require('../../scripts/windows/state-root.cjs');
test('machine tools use a user-owned root outside MSIX-virtualized AppData', () => {
  const home = "C:/Users/María & O'Brien";
  const root = defaultStateRoot(home);
  assert.equal(root, path.join(home, '.local/share/brief-dev'));
  assert.doesNotMatch(root, /AppData|codex-runtimes/i);
});
