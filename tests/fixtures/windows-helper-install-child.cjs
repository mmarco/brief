const fs = require('node:fs');
const path = require('node:path');
const { installWindowsHelper } = require('../../scripts/windows/helper-install.cjs');
const { nativeHelperFixture } = require('./windows-helper-artifact.cjs');
const [root, cacheRoot, mode, marker] = process.argv.slice(2);
const fixture = nativeHelperFixture(path.resolve(__dirname, '../..'));
const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
delete entry.cacheRelativeArchivePath;
const lock = {
  ...fixture.lock,
  version: fixture.lock.version + (mode === 'interrupt' ? '-interrupted' : ''),
  artifacts: { 'win32-arm64': entry },
};
if (mode === 'interrupt') {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    const result = rename(from, to);
    if (String(from) === path.join(root, 'resources/wacli') && String(to).includes('.wacli-previous-')) {
      fs.writeFileSync(marker, 'previous-held');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
    return result;
  };
}
installWindowsHelper({
  root,
  name: 'wacli',
  lock,
  cacheRoot,
  downloadFile: async (_url, file) => fs.copyFileSync(fixture.archive, file),
})
  .then((result) => console.log(JSON.stringify({ target: result.target })))
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
