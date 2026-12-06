import { app, utilityProcess } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UtilityClient } from '../../main/workers/utility-client';
import { verifyRun, type RunManifest } from './run';
const manifest = process.argv.find((a) => a.startsWith('--manifest='))?.slice(11);
if (!manifest) throw new Error('manifest-required');
const run = JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest;
verifyRun(run);
app.setPath('userData', run.root);
writeFileSync(join(run.root, 'main.pid'), String(process.pid), { mode: 0o600 });
// No content or raw errors reach the launching terminal.
console.log = () => {};
console.warn = () => {};
console.error = () => {};
void app.whenReady().then(async () => {
  const client = new UtilityClient<unknown>({
    workerPath: join(__dirname, 'apple-real-worker.cjs'),
    serviceName: 'Brief Mail Validation',
    label: 'mail-validation',
    fork: (path, options) => utilityProcess.fork(path, [], { serviceName: options.serviceName, stdio: 'pipe' }),
    route: (message) => {
      const reply = message as { id?: number; report?: unknown };
      return typeof reply.id === 'number' ? { id: reply.id, value: reply.report } : null;
    },
  });
  try {
    await client.request((id) => ({ id, manifest })).result;
  } catch {
    writeFileSync(
      join(run.root, 'apple-real.json'),
      JSON.stringify({ status: 'unavailable', reason: 'utility-worker-failed' }),
      { mode: 0o600 },
    );
  } finally {
    await client.dispose();
    app.quit();
  }
});
