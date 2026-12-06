const lock = require('../../resources/windows-dev-tools.lock.json');
const required = [
  'Microsoft.VisualStudio.Workload.VCTools',
  'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
  'Microsoft.VisualStudio.Component.VC.ATL.ARM64',
  'Microsoft.VisualStudio.Component.Windows11SDK.26100',
];
function probeCompiler(info = {}) {
  const missing = required.filter((id) => !(info.components || []).includes(id));
  const state = info.restartRequired
    ? 'blocked'
    : !info.installationPath
      ? 'missing'
      : missing.length || info.targetArch !== 'arm64' || info.version !== lock.compiler.version
        ? 'incompatible'
        : 'installed';
  return {
    state,
    installationPath: info.installationPath || null,
    version: info.version || null,
    components: info.components || [],
    targetArch: info.targetArch || null,
    missing,
  };
}
function compilerActions(report) {
  return report.state === 'installed' ? [] : [{ id: 'msvc', components: required }];
}
module.exports = { probeCompiler, compilerActions, required };
