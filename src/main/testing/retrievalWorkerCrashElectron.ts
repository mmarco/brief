/** Test-only Electron parent: kill exactly the utility process owned by this run. */
import { app, utilityProcess } from 'electron';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, workerPath] = process.argv.slice(2) as [string, string];
void app.whenReady().then(() => {
  const child = utilityProcess.fork(workerPath, [], {
    serviceName: 'retrieval-crash-test',
    stdio: 'inherit',
    env: { ...process.env, BRIEF_RETRIEVAL_DB: join(dir, 'db') },
  });
  child.on('message', () => writeFileSync(join(dir, 'worker-ready'), 'yes'));
  child.on('exit', () => {
    writeFileSync(join(dir, 'worker-exited'), 'yes');
    app.quit();
  });
  child.postMessage({ id: 1, type: 'status' });
  const timer = setInterval(() => {
    if (!existsSync(join(dir, 'kill-worker'))) return;
    clearInterval(timer);
    if (child.pid) process.kill(child.pid, 'SIGKILL');
  }, 5);
});
