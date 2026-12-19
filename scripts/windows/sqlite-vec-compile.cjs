'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process');
const { requireArm64 } = require('./native-artifact.cjs');
function compilerEnvironment(pin) {
  const finder = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe');
  const found = spawnSync(
    finder,
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
      '-format',
      'json',
      '-utf8',
    ],
    { encoding: 'utf8', windowsHide: true, shell: false },
  );
  if (found.status !== 0 || !found.stdout.trim()) throw Error('sqlite-vec-msvc-missing');
  const [installation] = JSON.parse(found.stdout);
  const installationPath = installation?.resolvedInstallationPath || installation?.installationPath;
  if (!installationPath) throw Error('sqlite-vec-msvc-missing');
  if (!/^[0-9.]+$/.test(pin.compiler.sdk)) throw Error('sqlite-vec-sdk-invalid');
  const devcmd = path.join(installationPath, 'Common7/Tools/VsDevCmd.bat');
  // The path is data in a quoted environment expansion. No CALL/double expansion or delayed expansion.
  // Capture privately: inherited environment values must never be written to logs.
  const command =
    '""%BRIEF_VEC_DEV_CMD%" -no_logo -arch=arm64 -host_arch=arm64 -winsdk=' + pin.compiler.sdk + ' >nul && set"';
  const configured = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', command], {
    env: { ...process.env, BRIEF_VEC_DEV_CMD: devcmd },
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: true,
    shell: false,
  });
  if (configured.status !== 0) throw Error('sqlite-vec-msvc-environment');
  const env = {};
  for (const line of configured.stdout.split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
  }
  const value = (name) => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  if (
    value('VCToolsVersion') !== pin.compiler.msvc ||
    value('WindowsSDKVersion')?.replace(/\\$/, '') !== pin.compiler.sdk ||
    value('VSCMD_ARG_TGT_ARCH') !== 'arm64' ||
    value('VSCMD_ARG_HOST_ARCH') !== 'arm64'
  )
    throw Error('sqlite-vec-compiler-target-mismatch');
  const compiler = path.join(value('VCToolsInstallDir'), 'bin/HostARM64/ARM64/cl.exe');
  if (requireArm64(compiler).sha256 !== pin.compiler.sha256) throw Error('sqlite-vec-compiler-integrity');
  return { compiler, env };
}
function compile(work, lockFile) {
  const pin = JSON.parse(fs.readFileSync(lockFile));
  const { compiler, env } = compilerEnvironment(pin);
  const args = [
    ...pin.compiler.flags,
    '/Fovec0.obj',
    '/Fevec0.dll',
    'sqlite-vec.c',
    '/link',
    ...pin.compiler.linkFlags,
  ];
  const result = spawnSync(compiler, args, { cwd: work, env, stdio: 'inherit', windowsHide: true, shell: false });
  if (result.error || result.status !== 0) throw Error('sqlite-vec-compile-failed');
  fs.writeFileSync(
    path.join(work, 'compiler.json'),
    JSON.stringify(
      {
        path: compiler,
        sha256: pin.compiler.sha256,
        fileVersion: pin.compiler.fileVersion,
        msvc: pin.compiler.msvc,
        sdk: pin.compiler.sdk,
        host: 'arm64',
        target: 'arm64',
        flags: args,
      },
      null,
      2,
    ),
  );
}
module.exports = { compilerEnvironment, compile };
if (require.main === module) {
  try {
    compile(process.argv[2], process.argv[3]);
  } catch (error) {
    console.error('[sqlite-vec] ' + error.message);
    process.exitCode = 1;
  }
}
