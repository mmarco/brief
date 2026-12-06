'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
function inspectPe(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') throw new Error('native-pe-invalid');
  const offset = bytes.readUInt32LE(60);
  if (offset + 6 > bytes.length || bytes.toString('ascii', offset, offset + 4) !== 'PE\0\0')
    throw new Error('native-pe-invalid');
  const machine = bytes.readUInt16LE(offset + 4);
  return {
    arch: machine === 0xaa64 ? 'arm64' : machine === 0x8664 ? 'x64' : 'unknown',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
function requireArm64(file) {
  const artifact = inspectPe(file);
  if (artifact.arch !== 'arm64') throw new Error('native-architecture-mismatch');
  return artifact;
}
function verifyLockedPackage(root, name) {
  const path = require('node:path');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  const installed = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json')));
  const entry = lock.packages['node_modules/' + name];
  const expected = entry?.link ? lock.packages[entry.resolved]?.version : entry?.version;
  if (!expected || installed.version !== expected)
    throw Object.assign(new Error('native-version-mismatch'), { code: 'native-version-mismatch' });
  return installed.version;
}
module.exports = { inspectPe, requireArm64, verifyLockedPackage };
