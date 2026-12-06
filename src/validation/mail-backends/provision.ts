import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, OWNER_LABEL, resourceName, saveRun, type RunManifest } from './run';
import versions from '../../../validation/nextcloud-mail/versions.json';

export const DOCKER_CONTEXT = 'colima-brief-mail-validation';
export function docker(args: string[]): string {
  // Captured output may contain credentials/content; callers never log arbitrary failures.
  return execFileSync('docker', ['--context', DOCKER_CONTEXT, ...args], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 180_000,
  });
}
export function occ(container: string, args: string[]): string {
  return docker(['exec', '-u', 'www-data', container, 'php', 'occ', ...args]);
}
export function owned(run: RunManifest, kind: RunManifest['resources'][number]['kind'], suffix: string): string {
  const name = resourceName(run, suffix);
  run.resources.push({ kind, name });
  saveRun(run); // journal before mutation, including partial failure
  return name;
}
export async function provision(artifact: string, mode: 'fixture' | 'real-setup' = 'fixture'): Promise<RunManifest> {
  if (createHash('sha256').update(readFileSync(artifact)).digest('hex') !== versions.mail.sha256)
    throw new Error('mail-checksum');
  docker(['info', '--format', '{{.ServerVersion}}']);
  const run = createRun(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  console.log(`Run manifest: ${join(run.root, 'manifest.json')}`);
  const label = `${OWNER_LABEL}=${run.id}`;
  const network = owned(run, 'network', 'fixture');
  docker(['network', 'create', ...(mode === 'fixture' ? ['--internal'] : []), '--label', label, network]);
  const volume = owned(run, 'volume', 'nextcloud-data');
  docker(['volume', 'create', '--label', label, volume]);
  if (mode === 'fixture') {
    const imap = owned(run, 'container', 'imap');
    docker([
      'run',
      '-d',
      '--name',
      imap,
      '--label',
      label,
      '--network',
      network,
      '--network-alias',
      'imap',
      '-p',
      '127.0.0.1::3143',
      '-e',
      'GREENMAIL_OPTS=-Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=fixture:fixture@fixture.test',
      versions.imap.image,
    ]);
  }
  const password = randomBytes(24).toString('hex');
  writeFileSync(join(run.root, 'credentials.json'), JSON.stringify({ user: 'probe', password }), { mode: 0o600 });
  const env = join(run.root, 'server.env');
  writeFileSync(
    env,
    `SQLITE_DATABASE=nextcloud\nNEXTCLOUD_ADMIN_USER=probe\nNEXTCLOUD_ADMIN_PASSWORD=${password}\nNEXTCLOUD_TRUSTED_DOMAINS=localhost 127.0.0.1\n`,
    { mode: 0o600 },
  );
  const server = owned(run, 'container', 'server');
  docker([
    'run',
    '-d',
    '--name',
    server,
    '--label',
    label,
    '--network',
    network,
    '-p',
    '127.0.0.1::80',
    '--env-file',
    env,
    '-v',
    `${volume}:/var/www/html`,
    versions.nextcloud.image,
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      ready = JSON.parse(occ(server, ['status', '--output=json'])).installed === true;
    } catch {
      /* initialization in progress */
    }
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!ready) throw new Error('nextcloud-init-timeout');
  docker(['cp', artifact, `${server}:/tmp/mail.tar.gz`]);
  docker(['exec', server, 'tar', '-xzf', '/tmp/mail.tar.gz', '-C', '/var/www/html/custom_apps']);
  docker(['exec', server, 'chown', '-R', 'www-data:www-data', '/var/www/html/custom_apps/mail']);
  occ(server, ['app:enable', 'mail']);
  occ(server, ['config:system:set', 'allow_local_remote_servers', '--type=boolean', '--value=true']);
  occ(server, ['background:cron']);
  occ(server, ['config:app:set', 'mail', 'importance_classification_default', '--value=no']);
  occ(server, ['config:system:set', 'appstoreenabled', '--type=boolean', '--value=false']);
  occ(server, ['config:system:set', 'has_internet_connection', '--type=boolean', '--value=false']);
  writeFileSync(join(run.root, 'health.json'), occ(server, ['status', '--output=json']), { mode: 0o600 });
  writeFileSync(join(run.root, 'apps.json'), occ(server, ['app:list', '--output=json']), { mode: 0o600 });
  writeFileSync(join(run.root, 'mode.json'), JSON.stringify({ mode }), { mode: 0o600 });
  console.log('Nextcloud and Mail provisioned. No web UI opened.');
  return run;
}
if (process.argv[1]?.endsWith('/provision.ts')) {
  const artifact = process.argv[2];
  if (!artifact) throw new Error('mail-artifact-required');
  provision(artifact).catch(() => {
    console.error('Provisioning failed; inspect private run diagnostics/resources.');
    process.exitCode = 1;
  });
}
