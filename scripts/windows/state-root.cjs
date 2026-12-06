const path = require('node:path'),
  os = require('node:os');
function defaultStateRoot(home = os.homedir()) {
  return path.join(home, '.local/share/brief-dev');
}
module.exports = { defaultStateRoot };
