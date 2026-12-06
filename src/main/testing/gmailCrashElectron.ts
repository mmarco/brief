/** Test-only Electron parent for the Gmail, Apple Mail, iMessage and Google Calendar crash tests. UtilityClient owns and reaps the real utilityProcess. */
import { app, utilityProcess } from 'electron';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UtilityClient, type WorkerHandle } from '../workers/utility-client';
const [dir, accountJson, barrier, workerPath] = process.argv.slice(2) as [string, string, string, string];
void app.whenReady().then(() => {
  const client = new UtilityClient({
    workerPath,
    serviceName: 'source-crash-test',
    label: 'source-crash-test',
    env: () => ({ ...process.env, BRIEF_CRASH_ARGS: JSON.stringify([dir, accountJson, barrier]) }),
    route: () => null,
    fork: (path, options) => {
      const child = utilityProcess.fork(path, [], {
        serviceName: options.serviceName,
        stdio: 'inherit',
        ...(options.env ? { env: options.env } : {}),
      });
      return {
        postMessage: child.postMessage.bind(child),
        on: child.on.bind(child),
        kill: () => {
          if (child.pid) process.kill(child.pid, 'SIGKILL');
          return true;
        },
      } as WorkerHandle;
    },
  });
  const request = client.request((id) => ({ id, type: 'test' }));
  void request.result.catch(() => {});
  const timer = setInterval(() => {
    if (!existsSync(join(dir, 'barrier'))) return;
    clearInterval(timer);
    void client.dispose().then(() => {
      writeFileSync(join(dir, 'worker-exited'), 'yes');
      app.quit();
    });
  }, 20);
});
