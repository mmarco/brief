/** Prepare a separate empty NC instance and official Google integration, without reading mail. */
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { resolveDotenvFile } from '../../main/dotenv';
import { provision, docker, occ } from './provision';
import { resourceName } from './run';

async function main(): Promise<void> {
  const artifact = process.argv[2];
  if (!artifact) throw new Error('artifact-required');
  const env = resolveDotenvFile(process.cwd());
  if (!env) throw new Error('oauth-client-unavailable');
  const config = parseEnv(readFileSync(env.path, 'utf8'));
  const clientId = config.BRIEF_GMAIL_OAUTH_CLIENT_ID,
    clientSecret = config.BRIEF_GMAIL_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('oauth-client-unavailable');
  const run = await provision(artifact, 'real-setup'),
    server = resourceName(run, 'server');
  const port = Number(docker(['port', server, '80/tcp']).trim().split(':').at(-1));
  if (!Number.isSafeInteger(port) || port < 1) throw new Error('loopback-port-unavailable');
  const origin = `http://127.0.0.1:${port}`;
  occ(server, ['config:system:set', 'overwrite.cli.url', `--value=${origin}`]);
  occ(server, ['config:system:set', 'overwritehost', `--value=127.0.0.1:${port}`]);
  occ(server, ['config:system:set', 'overwriteprotocol', '--value=http']);
  const payload = join(run.root, 'google-client-private.json');
  writeFileSync(payload, JSON.stringify({ clientId, clientSecret }), { mode: 0o600 });
  docker(['cp', payload, `${server}:/tmp/brief-google-client.json`]);
  try {
    const result = docker([
      'exec',
      server,
      'php',
      '-r',
      '$c=curl_init("http://127.0.0.1/index.php/apps/mail/api/integration/google"); curl_setopt_array($c,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_TIMEOUT=>30,CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>file_get_contents("/tmp/brief-google-client.json"),CURLOPT_USERPWD=>"probe:".getenv("NEXTCLOUD_ADMIN_PASSWORD"),CURLOPT_HTTPHEADER=>["OCS-APIRequest: true","Content-Type: application/json"]]); curl_exec($c); echo curl_getinfo($c,CURLINFO_HTTP_CODE);',
    ]);
    if (result !== '200') throw new Error(`oauth-config-http-${result}`);
  } finally {
    docker(['exec', server, 'rm', '-f', '/tmp/brief-google-client.json']);
    rmSync(payload);
  }
  const login = JSON.parse(readFileSync(join(run.root, 'credentials.json'), 'utf8')) as {
    user: string;
    password: string;
  };
  const loginPath = join(run.root, 'LOGIN.txt');
  writeFileSync(
    loginPath,
    `Local Nextcloud validation instance\n${origin}/index.php/apps/mail\nUsername: ${login.user}\nPassword: ${login.password}\n\nThis is a generated local test password, not your Google password.\nChoose Google sign-in in Mail and select the account you authorize.\nDo not send messages, change flags, or open unrelated apps.\n`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(run.root, 'real-selection.json'),
    JSON.stringify({
      accountSelection: 'pending-google-consent',
      metadata: 'standard-sync-authorized',
      bodySelection: 'newest-inbox',
      messageLimit: 10,
      readOnly: true,
    }),
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      origin,
      loginFile: loginPath,
      googleIntegrationConfigured: true,
      importanceClassificationDefault: 'disabled',
      mailAccountsCreated: 0,
    }),
  );
}
main().catch((error) => {
  const safe =
    error instanceof Error && /^[a-z-]+(?:\d+)?$/.test(error.message) ? error.message : 'private-setup-failure';
  console.error(safe);
  process.exitCode = 1;
});
