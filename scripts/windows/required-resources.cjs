const fs = require('node:fs');
const path = require('node:path');
const { selectArtifact } = require('./helper-artifact.cjs');
const { installed, mediaArtifact } = require('./helper-install.cjs');
function requiredResources(root) {
  const failures = [];
  for (const name of ['gog', 'wacli', 'slacrawl', 'reader-media']) {
    try {
      const lock = JSON.parse(fs.readFileSync(path.join(root, name + '.lock.json'), 'utf8'));
      const artifact =
        name === 'reader-media' ? mediaArtifact(lock) : selectArtifact(lock, { platform: 'win32', arch: 'arm64' });
      if (artifact.available === false) throw Error(artifact.reason);
      if (!installed(path.join(root, 'resources', name), artifact))
        throw Error('verified installation missing or changed; run npm run install:helpers');
    } catch (error) {
      failures.push(name + ': ' + error.message);
    }
  }
  return failures;
}
module.exports = { requiredResources };
