const { test } = require('node:test');
const assert = require('node:assert/strict');
const { probeMachine } = require('../../scripts/windows/tooling.cjs');
test('isolated tooling fallback is explicit and does not change application architecture', async () => {
  const spec = {
    id: 'python',
    version: '3.12.10',
    arch: 'arm64',
    fallback: { architecture: 'x64', reason: 'native MSI failed' },
  };
  const report = await probeMachine({
    tools: [spec],
    osArch: 'arm64',
    nodeArch: 'arm64',
    probe: () => ({ path: 'C:/owned/python.exe', version: '3.12.10', arch: 'x64', fallback: true }),
  });
  assert.equal(report.tools[0].state, 'installed');
  assert.equal(report.tools[0].reason, 'tooling-only-x64-fallback');
  assert.equal(report.appReady, false);
});
