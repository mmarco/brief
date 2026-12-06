const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
function publishFile(source, destination, io = fs) {
  io.mkdirSync(path.dirname(destination), { recursive: true });
  const temp = destination + '.' + crypto.randomUUID() + '.tmp';
  try {
    io.copyFileSync(source, temp);
    io.renameSync(temp, destination);
  } finally {
    if (io.existsSync(temp)) io.unlinkSync(temp);
  }
}
module.exports = { publishFile };
if (require.main === module) {
  try {
    for (let i = 2; i < process.argv.length; i += 2) publishFile(process.argv[i], process.argv[i + 1]);
  } catch {
    console.error('runtime-publication-failed');
    process.exitCode = 2;
  }
}
