'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto');
if (process.platform !== 'win32' || process.arch !== 'arm64') throw Error('windows-file-facts-platform');
const file = path.join(__dirname, 'build/file-facts.node');
const stamp = JSON.parse(fs.readFileSync(path.join(__dirname, 'build/provenance.json'), 'utf8'));
const bytes = fs.readFileSync(file),
  pe = bytes.length >= 64 ? bytes.readUInt32LE(60) : -1;
if (
  stamp.target !== 'win32-arm64' ||
  stamp.packageVersion !== require('./package.json').version ||
  pe < 0 ||
  pe + 6 > bytes.length ||
  bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0' ||
  bytes.readUInt16LE(pe + 4) !== 0xaa64 ||
  createHash('sha256').update(bytes).digest('hex') !== stamp.output.sha256 ||
  createHash('sha256')
    .update(fs.readFileSync(path.join(__dirname, 'facts.cc')))
    .digest('hex') !== stamp.sourceSha256
)
  throw Error('windows-file-facts-stale; run npm run rebuild:electron');
const binding = require(file);
module.exports = {
  inspectFd(fd) {
    if (!Number.isInteger(fd) || fd < 0) throw Error('invalid-file-descriptor');
    fs.fstatSync(fd);
    return binding.inspectFd(fd);
  },
  inspectPath(file) {
    return binding.inspectPath(file);
  },
};
