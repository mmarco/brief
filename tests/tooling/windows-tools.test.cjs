const { test } = require('node:test');
const assert = require('node:assert/strict');
const { probeMachine, planInstalls } = require('../../scripts/windows/tooling.cjs');
test('doctor reports missing npm without mutation or leaking environment', async () => {
  const mutations = [];
  const report = await probeMachine({
    osArch: 'arm64',
    nodeArch: 'arm64',
    env: { SECRET: 'TOKEN_SENTINEL' },
    tools: [
      { id: 'node', version: '24.22.0', arch: 'arm64' },
      { id: 'npm', version: '11.0.0', arch: 'any' },
    ],
    probe: async (id) =>
      id === 'node' ? { path: 'C:\\Program Files\\nodejs\\node.exe', version: '24.22.0', arch: 'arm64' } : null,
    mutate: (...args) => mutations.push(args),
  });
  assert.equal(report.osArch, 'arm64');
  assert.equal(report.tools.find((t) => t.id === 'npm').state, 'missing');
  assert.equal(JSON.stringify(report).includes('TOKEN_SENTINEL'), false);
  assert.deepEqual(mutations, []);
});
test('bundled runtime is not a standalone development installation', async () => {
  const report = await probeMachine({
    osArch: 'arm64',
    nodeArch: 'arm64',
    tools: [{ id: 'node', version: '24.22.0', arch: 'arm64' }],
    probe: async () => ({
      path: 'C:\\Users\\person\\.cache\\codex-runtimes\\node.exe',
      version: '24.22.0',
      arch: 'arm64',
    }),
  });
  assert.equal(report.tools[0].state, 'incompatible');
  assert.equal(report.tools[0].reason, 'app-managed-runtime');
});
test('literal Unicode paths remain data and installation plan is ordered', async () => {
  const path = 'C:\\tools\\María & $(echo nope)\\node.exe';
  const report = await probeMachine({
    osArch: 'arm64',
    nodeArch: 'arm64',
    tools: [
      { id: 'node', version: '24.22.0', arch: 'arm64' },
      { id: 'uv', version: '0.13.1', arch: 'arm64' },
    ],
    probe: async (id) => (id === 'node' ? { path, version: '24.22.0', arch: 'arm64' } : null),
  });
  assert.equal(report.tools[0].path, path);
  assert.deepEqual(
    planInstalls(report, { tools: [{ id: 'node' }, { id: 'uv' }] }).map((t) => t.id),
    ['uv'],
  );
});
const { toolRoot } = require('../../scripts/windows/tooling.cjs');
const lock = require('../../resources/windows-dev-tools.lock.json');
test('npm is verified from its providing Node installation', () =>
  assert.equal(
    toolRoot(
      lock.tools.find((t) => t.id === 'npm'),
      'C:/owned',
    ),
    toolRoot(
      lock.tools.find((t) => t.id === 'node'),
      'C:/owned',
    ),
  ));
