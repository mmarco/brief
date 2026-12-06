/** Internal storage inspection only; this is not a supported product datastore API. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { docker } from './provision';
import { assertOwnedResource, resourceName, verifyRun, type RunManifest } from './run';
const manifest = process.argv[2];
if (!manifest) throw new Error('manifest-required');
const run = JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest;
verifyRun(run);
const server = resourceName(run, 'server');
const labels = JSON.parse(docker(['inspect', '--format', '{{json .Config.Labels}}', server])) as Record<string, string>;
assertOwnedResource(run, 'container', server, labels);
try {
  docker(['cp', resolve('src/validation/mail-backends/datastore.php'), `${server}:/tmp/brief-datastore.php`]);
  const result = JSON.parse(docker(['exec', server, 'php', '/tmp/brief-datastore.php'])) as unknown;
  const report = {
    schema: 1,
    runId: run.id,
    baseline: run.baseline,
    evidence: 'internal-sqlite-readonly-and-file-inventory',
    nextcloud: '35.0.0',
    mail: '5.10.14',
    result,
  };
  writeFileSync(join(run.root, 'datastore.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
} finally {
  docker(['exec', server, 'rm', '-f', '/tmp/brief-datastore.php']);
}
