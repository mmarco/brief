'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [mode, file, ...literal] = process.argv.slice(2);
function publish(suffix, value) {
  const target = file + suffix,
    temporary = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value));
  fs.renameSync(temporary, target);
}
if (mode === 'leaf') {
  publish('.leaf', { pid: process.pid, argv: literal });
  setInterval(() => process.stdout.write('leaf-alive\n'), 50);
} else {
  const child = spawn(process.execPath, [__filename, 'leaf', file, ...literal], {
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: false,
    detached: mode === 'orphan' || mode === 'detached',
  });
  publish('.root', { pid: process.pid, child: child.pid });
  if (mode === 'orphan') setTimeout(() => process.exit(7), 100);
  else setInterval(() => {}, 1000);
}
