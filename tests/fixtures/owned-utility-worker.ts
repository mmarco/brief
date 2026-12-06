import { startOwnedProcess } from '../../src/shared/node/ownedProcess';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
process.parentPort.on('message', (event) => {
  const file = (event.data as { file: string }).file;
  const owned = startOwnedProcess({
    file: process.env.BRIEF_TEST_NODE!,
    args: [resolve('tests/fixtures/owned-process-tree.cjs'), 'tree', file],
  });
  owned.child.stdout?.resume();
  owned.child.stderr?.resume();
  const ready = setInterval(() => {
    if (existsSync(file + '.leaf')) {
      clearInterval(ready);
      process.parentPort.postMessage({ started: true });
    }
  }, 10);
});
