const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
function nativeHelperFixture(root, name = 'reader-media') {
  const lock = JSON.parse(fs.readFileSync(path.join(root, name + '.lock.json'), 'utf8'));
  const artifact = lock.artifacts['win32-arm64'];
  const archive = path.join(os.homedir(), '.local/share/brief-dev', artifact.cacheRelativeArchivePath);
  return { lock, artifact, archive };
}
module.exports = { nativeHelperFixture };
