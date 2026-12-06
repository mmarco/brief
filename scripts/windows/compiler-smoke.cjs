const fs = require('node:fs'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process'),
  crypto = require('node:crypto');
const { peArch } = require('./tooling.cjs');
function compileProbe(report, stateRoot) {
  const dev = path.join(report.installationPath, 'Common7/Tools/VsDevCmd.bat');
  const command =
    '""%BRIEF_VSDEVCMD%" -no_logo -arch=arm64 -host_arch=arm64 -winsdk=' + report.sdk.version + ' >nul && set"';
  const setup = spawnSync('cmd.exe', ['/d', '/v:off', '/u', '/s', '/c', command], {
    env: { ...process.env, BRIEF_VSDEVCMD: dev },
    windowsHide: true,
    windowsVerbatimArguments: true,
    shell: false,
    encoding: null,
  });
  if (setup.status !== 0) throw Error('compiler-environment-failed');
  const env = { ...process.env };
  for (const line of setup.stdout.toString('utf16le').split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
  }
  const root = path.join(stateRoot, 'compiler-probes', crypto.randomUUID());
  fs.mkdirSync(root, { recursive: true });
  const source = path.join(root, 'hello.c'),
    binary = path.join(root, 'hello.exe');
  fs.writeFileSync(source, '#include <stdio.h>\nint main(void){puts("brief-arm64-compiler-ok");return 0;}\n');
  const compile = spawnSync(
    report.compiler,
    ['/nologo', '/W4', '/WX', source, '/Fo' + path.join(root, 'hello.obj'), '/Fe' + binary],
    { env, encoding: 'utf8', windowsHide: true, shell: false },
  );
  if (compile.status !== 0) throw Error('arm64-compile-failed: ' + compile.stdout + compile.stderr);
  if (peArch(binary) !== 'arm64') throw Error('compiler-produced-non-arm64');
  const run = spawnSync(binary, [], { env, encoding: 'utf8', windowsHide: true, shell: false });
  if (run.status !== 0 || run.stdout.trim() !== 'brief-arm64-compiler-ok') throw Error('arm64-execution-failed');
  const evidence = {
    state: 'verified',
    targetArch: 'arm64',
    peMachine: '0xaa64',
    output: run.stdout.trim(),
    version: report.version,
    sdkVersion: report.sdk.version,
    compiler: report.compiler,
    at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(stateRoot, 'compiler-evidence.json'), JSON.stringify(evidence, null, 2));
  return evidence;
}
module.exports = { compileProbe };
if (require.main === module) {
  try {
    console.log(
      JSON.stringify(compileProbe(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), process.argv[3]), null, 2),
    );
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
