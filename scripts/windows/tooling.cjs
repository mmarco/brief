const { defaultStateRoot } = require('./state-root.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const lock = require('../../resources/windows-dev-tools.lock.json');
function toolRoot(tool, stateRoot = defaultStateRoot()) {
  if (tool.providedBy)
    return toolRoot(
      lock.tools.find((t) => t.id === tool.providedBy),
      stateRoot,
    );
  return path.join(stateRoot, 'tools', tool.id, tool.version);
}
function peArch(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(64);
      fs.readSync(fd, head, 0, 64, 0);
      if (head.toString('ascii', 0, 2) !== 'MZ') return 'unknown';
      const pe = Buffer.alloc(6);
      fs.readSync(fd, pe, 0, 6, head.readUInt32LE(60));
      if (pe.toString('ascii', 0, 4) !== 'PE\0\0') return 'unknown';
      return { 43620: 'arm64', 34404: 'x64', 332: 'x86' }[pe.readUInt16LE(4)] || 'unknown';
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 'unknown';
  }
}
async function probeMachine(io) {
  const tools = [];
  for (const spec of io.tools) {
    let found;
    try {
      found = await io.probe(spec.id, spec);
    } catch {
      found = null;
    }
    const row = {
      id: spec.id,
      path: found?.path || null,
      version: found?.version || null,
      arch: found?.arch || null,
      state: 'missing',
    };
    if (found) {
      const managed = /[\\/]codex-runtimes[\\/]/i.test(found.path);
      const versionOk = spec.version === found.version;
      const fallback = found.fallback === true && spec.fallback?.architecture === found.arch;
      const archOk = spec.arch === 'any' || spec.arch === found.arch || fallback;
      row.state = managed || !versionOk || !archOk ? 'incompatible' : 'installed';
      if (managed) row.reason = 'app-managed-runtime';
      else if (!versionOk) row.reason = 'version-mismatch';
      else if (!archOk) row.reason = 'architecture-mismatch';
      else if (fallback) row.reason = 'tooling-only-x64-fallback';
    }
    tools.push(row);
  }
  return {
    osArch: io.osArch,
    nodeArch: io.nodeArch,
    tools,
    stages: {
      tools: tools.every((t) => t.state === 'installed'),
      mcp: false,
      skills: false,
      index: false,
      dependencies: false,
      runtime: false,
      parity: false,
    },
    appReady: false,
  };
}
function planInstalls(report, manifest) {
  return manifest.tools.filter((t) => report.tools.find((r) => r.id === t.id)?.state !== 'installed');
}
function nativeProbe(spec, stateRoot) {
  const managed = path.join(toolRoot(spec, stateRoot), spec.bin);
  const names = spec.id === 'npm' ? ['npm.cmd'] : [spec.command || spec.id + '.exe'];
  const fallbackPath = spec.fallback
    ? path.join(stateRoot || defaultStateRoot(), spec.fallback.relativeRoot, spec.bin)
    : null;
  const candidates = [managed, ...(fallbackPath ? [fallbackPath] : [])];
  for (const name of names) {
    const result = spawnSync('where.exe', [name], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (result.status === 0) candidates.push(...result.stdout.trim().split(/\r?\n/));
  }
  for (const file of [...new Set(candidates)]) {
    if (!fs.existsSync(file) || /[\\/]WindowsApps[\\/]/i.test(file)) continue;
    const fileIsJs = file.endsWith('.js');
    const executable = fileIsJs
      ? path.join(
          toolRoot(
            lock.tools.find((t) => t.id === 'node'),
            stateRoot,
          ),
          'node.exe',
        )
      : file;
    const args = fileIsJs ? [file, '--version'] : spec.versionArgs || ['--version'];
    if (file.endsWith('.cmd')) continue;
    const result = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 8000, shell: false });
    if (result.status !== 0) continue;
    const output = result.stdout.trim().replace(/\.windows\./g, '.');
    const version = output.match(/\d+\.\d+\.\d+(?:\.\d+)?/)?.[0];
    return {
      path: file,
      version: version || 'unknown',
      arch: spec.arch === 'any' ? 'any' : peArch(file),
      fallback: file === fallbackPath,
    };
  }
  return null;
}
function inspectMachine(stateRoot) {
  return probeMachine({
    osArch: os.arch(),
    nodeArch: process.arch,
    tools: lock.tools,
    probe: (_id, spec) => nativeProbe(spec, stateRoot),
  });
}
module.exports = { probeMachine, planInstalls, toolRoot, peArch, inspectMachine, nativeProbe };
if (require.main === module)
  inspectMachine(process.argv[2]).then((report) => {
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.stages.tools ? 0 : 2;
  });
