'use strict';
// Build-time allowlist. The locks, rather than install stamps, authorize bytes.
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '../..');
const manifest = require('../../resources/windows-package-manifest.json');
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
function checkedFile(root, relative, expected, encoding = 'raw') {
  const file = path.resolve(root, relative);
  if (!file.startsWith(path.resolve(root) + path.sep)) throw Error('Invalid resource path: ' + relative);
  if (!fs.existsSync(file)) throw Error('missing packaged resource: ' + relative);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Non-regular packaged resource: ' + relative);
  const bytes = fs.readFileSync(file);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const pinnedSha =
    encoding === 'utf8-lf'
      ? crypto
          .createHash('sha256')
          .update(new TextDecoder('utf8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n'))
          .digest('hex')
      : sha;
  if (expected && pinnedSha !== expected) throw Error('Resource hash mismatch: ' + relative);
  return { path: relative, sha256: sha, pinSha256: pinnedSha, hashEncoding: encoding, bytes: stat.size };
}
function verifyWindowsResources(root) {
  const verified = [];
  for (const helper of manifest.helpers) {
    const pin = read(helper.lock).artifacts['win32-arm64'];
    verified.push(checkedFile(root, helper.path, pin.executableSha256));
  }
  const media = read(manifest.mediaLock).artifacts['win32-arm64'];
  for (const name of ['ffmpeg', 'ffprobe'])
    verified.push(checkedFile(root, 'reader-media/ffmpeg/arm64/' + name + '.exe', media.outputs[name]));
  for (const entry of media.payloadFiles) {
    if (entry.path.startsWith('ffmpeg/')) continue;
    verified.push(checkedFile(root, 'reader-media/' + entry.path, entry.sha256));
  }
  for (const [name, hash] of Object.entries(read(manifest.pdfHostLock).files))
    verified.push(checkedFile(root, 'pdfjs-host/' + name, hash, 'utf8-lf'));
  for (const helper of ['wacli', 'slacrawl']) verified.push(checkedFile(root, helper + '/LICENSE.txt'));
  for (const name of fs.readdirSync(path.join(ROOT, 'resources/media-notices'))) {
    const expected = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(ROOT, 'resources/media-notices', name)))
      .digest('hex');
    verified.push(checkedFile(root, 'media-notices/' + name, expected));
  }
  if (fs.existsSync(path.join(root, 'imsg'))) throw Error('Apple resources in Windows package');
  return verified;
}
function requireArm64PE(file) {
  const b = fs.readFileSync(file),
    offset = b.length >= 64 ? b.readUInt32LE(60) : 0;
  if (
    b.toString('ascii', 0, 2) !== 'MZ' ||
    offset + 6 > b.length ||
    b.readUInt32LE(offset) !== 0x4550 ||
    b.readUInt16LE(offset + 4) !== 0xaa64
  )
    throw Error('Expected Windows ARM64 PE: ' + file);
}
module.exports = { verifyWindowsResources, checkedFile, requireArm64PE };
