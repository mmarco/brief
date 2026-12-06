import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { docker, occ } from './provision';
import { resourceName, verifyRun, type RunManifest } from './run';

export function runMailBackgroundJob(server: string, accountId: string): void {
  const jobs = JSON.parse(occ(server, ['background-job:list', '--output=json'])) as {
    id: string;
    class: string;
    argument: string;
  }[];
  const job = jobs.find(
    (j) =>
      j.class === 'OCA\\Mail\\BackgroundJob\\SyncJob' &&
      String((JSON.parse(j.argument) as { accountId?: number }).accountId) === accountId,
  );
  if (!job) throw new Error('mail-background-job-missing');
  occ(server, ['background-job:execute', '--force-execute', job.id]);
}

async function gate(manifest: string): Promise<void> {
  const run = JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest;
  verifyRun(run);
  const server = resourceName(run, 'server'),
    imap = resourceName(run, 'imap');
  const request = async (path: string): Promise<{ status: number; data: unknown; bytes: Buffer }> => {
    const encoded = Buffer.from(path).toString('base64');
    const output = docker([
      'exec',
      server,
      'php',
      '-r',
      `$c=curl_init("http://127.0.0.1".base64_decode("${encoded}")); curl_setopt_array($c,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_TIMEOUT=>40,CURLOPT_USERPWD=>"probe:".getenv("NEXTCLOUD_ADMIN_PASSWORD"),CURLOPT_HTTPHEADER=>["OCS-APIRequest: true","Accept: application/json"]]); $b=curl_exec($c); echo json_encode(["status"=>curl_getinfo($c,CURLINFO_HTTP_CODE),"body"=>base64_encode($b===false?"":$b)]);`,
    ]);
    const wire = JSON.parse(output) as { status: number; body: string };
    const bytes = Buffer.from(wire.body, 'base64');
    let data: unknown = null;
    try {
      data = JSON.parse(bytes.toString());
    } catch {
      /* binary/error response */
    }
    return { status: wire.status, data, bytes };
  };
  const raw = [
    'From: Sender <sender@fixture.test>',
    'To: fixture@fixture.test',
    'Subject: Fixture gate',
    'Message-ID: <gate@fixture.test>',
    'Date: Sat, 19 Sep 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=gate',
    '',
    '--gate',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Gate body retained offline.',
    '--gate',
    'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename=gate.bin',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('fixture attachment bytes').toString('base64'),
    '--gate--',
    '',
  ].join('\r\n');
  writeFileSync(join(run.root, 'gate.eml'), raw, { mode: 0o600 });
  const setupPath = join(run.root, 'gate-setup.json');
  let accountId: string | undefined;
  if (existsSync(setupPath)) {
    accountId = (JSON.parse(readFileSync(setupPath, 'utf8')) as { accountId: string }).accountId;
  } else {
    docker([
      'exec',
      server,
      'php',
      '-r',
      `$s=fsockopen("imap",3143,$e,$m,10); if(!$s)exit(1); stream_set_timeout($s,10); fgets($s); fwrite($s,"a LOGIN fixture fixture\\r\\n"); if(!str_contains(fgets($s),"a OK"))exit(2); $raw=base64_decode("${Buffer.from(raw).toString('base64')}"); fwrite($s,"b APPEND INBOX {".strlen($raw)."}\\r\\n"); if(!str_starts_with(fgets($s),"+"))exit(3); fwrite($s,$raw."\\r\\n"); do{$line=fgets($s);}while($line!==false&&!str_starts_with($line,"b ")); if(!str_contains($line?:"","b OK"))exit(4); fclose($s);`,
    ]);
    const created = occ(server, [
      'mail:account:create',
      'probe',
      'Fixture',
      'fixture@fixture.test',
      'imap',
      '3143',
      'none',
      'fixture',
      'fixture',
      'imap',
      '3025',
      'none',
      'fixture',
      'fixture',
    ]);
    accountId = created.match(/Account (\d+)/)?.[1];
    if (!accountId) throw new Error('account-create');
    writeFileSync(setupPath, JSON.stringify({ accountId }), { mode: 0o600 });
    runMailBackgroundJob(server, accountId);
  }
  runMailBackgroundJob(server, accountId!);
  const boxes = await request(`/index.php/apps/mail/api/mailboxes?accountId=${accountId}`);
  writeFileSync(join(run.root, 'boxes-private.json'), JSON.stringify({ status: boxes.status, data: boxes.data }), {
    mode: 0o600,
  });
  const boxData = boxes.data as { mailboxes?: { databaseId: number; name: string }[] };
  const inbox = boxData?.mailboxes?.find((b) => b.name === 'INBOX');
  if (!inbox) throw new Error(`enumeration-http-${boxes.status}`);
  const messages = await request(
    `/index.php/apps/mail/api/messages?mailboxId=${inbox.databaseId}&limit=100&view=singleton`,
  );
  writeFileSync(
    join(run.root, 'messages-private.json'),
    JSON.stringify({ status: messages.status, data: messages.data }),
    { mode: 0o600 },
  );
  const list = messages.data as { databaseId: number }[];
  if (!Array.isArray(list) || list.length !== 1) throw new Error('message-enumeration');
  const id = list[0]!.databaseId;
  const bodyPath = `/ocs/v2.php/apps/mail/message/${id}?format=json`;
  // OCS routes are declared in the pinned appinfo/routes.php.
  const body = await request(bodyPath);
  writeFileSync(join(run.root, 'body-private.json'), JSON.stringify({ status: body.status, data: body.data }), {
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      accountCreated: true,
      mailboxCount: boxData.mailboxes?.length,
      messageCount: list.length,
      bodyStatus: body.status,
    }),
  );
  const full = body.data as { ocs?: { data?: { body?: string; attachments?: { id: string }[] } } };
  if (body.status !== 200 || !JSON.stringify(full.ocs?.data).includes('Gate body retained offline.'))
    throw new Error('body-roundtrip');
  const attachment = full.ocs?.data?.attachments?.[0];
  if (!attachment) throw new Error('attachment-enumeration');
  const attachmentPath = `/index.php/apps/mail/api/messages/${id}/attachment/${attachment.id}`;
  const file = await request(attachmentPath);
  const expectedHash = createHash('sha256').update('fixture attachment bytes').digest('hex');
  if (file.status !== 200 || createHash('sha256').update(file.bytes).digest('hex') !== expectedHash)
    throw new Error('attachment-roundtrip');
  const denial = docker([
    'exec',
    server,
    'php',
    '-r',
    '$s=@fsockopen("1.1.1.1",443,$e,$m,3); echo $s ? "reachable" : "denied"; if($s) fclose($s);',
  ]);
  if (denial !== 'denied') throw new Error('external-network-not-denied');
  docker(['pause', imap]);
  docker(['restart', server]);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const offlineBody = await request(bodyPath),
    offlineFile = await request(attachmentPath);
  const offlineHealth = JSON.parse(occ(server, ['status', '--output=json'])) as {
    installed: boolean;
    maintenance: boolean;
    versionstring: string;
  };
  const offlineList = await request(
    `/index.php/apps/mail/api/messages?mailboxId=${inbox.databaseId}&limit=100&view=singleton`,
  );
  writeFileSync(
    join(run.root, 'offline-private.json'),
    JSON.stringify({ body: offlineBody.data, file: offlineFile.data }),
    { mode: 0o600 },
  );
  docker(['unpause', imap]);
  const restoredBody = await request(bodyPath),
    restoredFile = await request(attachmentPath);
  const restored =
    restoredBody.status === 200 &&
    restoredFile.status === 200 &&
    createHash('sha256').update(restoredFile.bytes).digest('hex') === expectedHash;
  if (!offlineHealth.installed || offlineHealth.maintenance || offlineList.status !== 200 || !restored)
    throw new Error('offline-control-failed');
  const report = {
    schema: 1,
    runId: run.id,
    baseline: run.baseline,
    online: {
      messages: list.length,
      bodyStatus: body.status,
      attachmentStatus: file.status,
      attachmentSha256: expectedHash,
    },
    externalNetwork: denial,
    offline: {
      bodyStatus: offlineBody.status,
      attachmentStatus: offlineFile.status,
      cachedListStatus: offlineList.status,
      serverHealthy: true,
    },
    restored: { bodyStatus: restoredBody.status, attachmentStatus: restoredFile.status, attachmentMatches: true },
    nextcloudVersion: offlineHealth.versionstring,
    verdict: offlineBody.status !== 200 || offlineFile.status !== 200 ? 'reject' : 'inconclusive',
  };
  writeFileSync(join(run.root, 'gate.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
}
const manifest = process.argv[2];
if (!manifest) throw new Error('manifest-required');
gate(manifest).catch((error) => {
  // Only our fixed code strings are safe; arbitrary transport errors stay private.
  const code = error instanceof Error && /^[a-z-]+(?:\d+)?$/.test(error.message) ? error.message : 'private-diagnostic';
  if (manifest) {
    const run = JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest;
    verifyRun(run);
    writeFileSync(join(run.root, 'gate-error-private.txt'), String(error), { mode: 0o600 });
  }
  console.error('Gate harness stopped:', code);
  process.exitCode = 1;
});
