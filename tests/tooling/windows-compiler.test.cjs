const { test } = require('node:test');
const assert = require('node:assert/strict');
const { probeCompiler, compilerActions } = require('../../scripts/windows/compiler.cjs');
const required = [
  'Microsoft.VisualStudio.Workload.VCTools',
  'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
  'Microsoft.VisualStudio.Component.VC.ATL.ARM64',
];
test('compiler requires ARM64 and ATL instead of trusting cl on PATH', () => {
  const report = probeCompiler({
    installationPath: 'C:\\VS',
    version: '18',
    components: required.slice(0, 2),
    targetArch: 'arm64',
  });
  assert.equal(report.state, 'incompatible');
  assert.deepEqual(report.missing, [required[2], 'Microsoft.VisualStudio.Component.Windows11SDK.26100']);
  assert.equal(compilerActions(report).length, 1);
});
test('x64 only compiler is not native ARM64 readiness', () =>
  assert.equal(
    probeCompiler({ installationPath: 'C:\\VS', components: required, targetArch: 'x64' }).state,
    'incompatible',
  ));
test('pending restart is blocked even with compiler components', () =>
  assert.equal(
    probeCompiler({ installationPath: 'C:\\VS', components: required, targetArch: 'arm64', restartRequired: true })
      .state,
    'blocked',
  ));
test('valid ARM64 component set is installed', () =>
  assert.equal(
    probeCompiler({
      installationPath: 'C:\\VS',
      version: '17.14.42',
      components: [...required, 'Microsoft.VisualStudio.Component.Windows11SDK.26100'],
      targetArch: 'arm64',
    }).state,
    'installed',
  ));
test('SDK is a separately required compiler fact', () => {
  const r = probeCompiler({
    installationPath: 'C:/VS',
    version: '17.14.42',
    components: required,
    targetArch: 'arm64',
  });
  assert.equal(r.state, 'incompatible');
  assert.ok(r.missing.some((id) => id.includes('SDK')));
});
test('different compiler product version cannot satisfy the lock', () => {
  const r = probeCompiler({
    installationPath: 'C:/VS',
    version: '17.13.0',
    components: [...required, 'Microsoft.VisualStudio.Component.Windows11SDK.26100'],
    targetArch: 'arm64',
  });
  assert.equal(r.state, 'incompatible');
});
