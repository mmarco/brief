/** NC-only real Gmail smoke check. This does not claim parity with Brief's Gmail API lane. */
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { docker, occ } from './provision';
import { resourceName, verifyRun, type RunManifest } from './run';

async function main(): Promise<void> {
  const manifest = process.argv[2];
  if (!manifest) throw new Error('manifest-required');
  const run = JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest;
  verifyRun(run);
  const mode = JSON.parse(readFileSync(join(run.root, 'mode.json'), 'utf8')) as { mode: string };
  const selection = JSON.parse(readFileSync(join(run.root, 'real-selection.json'), 'utf8')) as {
    metadata: string;
    messageLimit: number;
    readOnly: boolean;
  };
  if (
    mode.mode !== 'real-setup' ||
    selection.metadata !== 'standard-sync-authorized' ||
    !selection.readOnly ||
    selection.messageLimit !== 10
  )
    throw new Error('real-scope-not-authorized');
  const server = resourceName(run, 'server');
  const request = (path: string, disableClassification = false): { status: number; data: unknown; bytes: Buffer } => {
    if (!path.startsWith('/index.php/apps/mail/api/') && !path.startsWith('/ocs/v2.php/apps/mail/message/'))
      throw new Error('unexpected-api-path');
    const encoded = Buffer.from(path).toString('base64');
    // Transfer response bytes as a private file, never through exec's stdout buffer.
    const temporary = join(run.root, 'response-private.tmp');
    let bytes: Buffer;
    let status: number;
    try {
      const result = docker([
        'exec',
        server,
        'php',
        '-r',
        `$f=fopen("/tmp/brief-response-private","wb");chmod("/tmp/brief-response-private",0600);$c=curl_init("http://127.0.0.1".base64_decode("${encoded}"));curl_setopt_array($c,[CURLOPT_FILE=>$f,${disableClassification ? 'CURLOPT_CUSTOMREQUEST=>"PATCH",CURLOPT_POSTFIELDS=>\'{"classificationEnabled":false}\',' : ''}CURLOPT_TIMEOUT=>120,CURLOPT_USERPWD=>"probe:".getenv("NEXTCLOUD_ADMIN_PASSWORD"),CURLOPT_HTTPHEADER=>["OCS-APIRequest: true","Accept: application/json","Content-Type: application/json"]]);$ok=curl_exec($c);fclose($f);echo json_encode(["status"=>curl_getinfo($c,CURLINFO_HTTP_CODE),"complete"=>$ok!==false]);`,
      ]);
      const wire = JSON.parse(result) as { status: number; complete: boolean };
      if (!wire.complete) throw new Error('response-transfer-incomplete');
      docker(['cp', `${server}:/tmp/brief-response-private`, temporary]);
      chmodSync(temporary, 0o600);
      bytes = readFileSync(temporary);
      status = wire.status;
    } finally {
      docker(['exec', server, 'rm', '-f', '/tmp/brief-response-private']);
      try {
        unlinkSync(temporary);
      } catch {
        /* absent after failed transfer */
      }
    }
    let data: unknown = null;
    try {
      data = JSON.parse(bytes.toString());
    } catch {
      /* binary */
    }
    return { status, data, bytes };
  };
  const accountsResponse = request('/index.php/apps/mail/api/accounts');
  if (accountsResponse.status !== 200 || !Array.isArray(accountsResponse.data))
    throw new Error('account-enumeration-unavailable');
  const accounts = accountsResponse.data as {
    accountId: number;
    emailAddress: string;
    imapHost: string;
    authMethod: string;
    classificationEnabled: boolean;
    trashRetentionDays: number | null;
    outOfOfficeFollowsSystem: boolean;
  }[];
  const eligible = accounts.filter((a) => a.imapHost === 'imap.gmail.com' && a.authMethod === 'xoauth2');
  if (eligible.length !== 1) throw new Error('select-one-google-account');
  let account = eligible[0]!;
  if (account.classificationEnabled === true) {
    const patched = request(`/index.php/apps/mail/api/accounts/${account.accountId}`, true);
    if (patched.status !== 200) throw new Error('disable-classification-failed');
    const refreshed = request('/index.php/apps/mail/api/accounts');
    if (!Array.isArray(refreshed.data)) throw new Error('account-verification-failed');
    account = refreshed.data.find((a: { accountId: number }) => a.accountId === account.accountId) as typeof account;
    if (!account) throw new Error('account-verification-failed');
  }
  console.log(
    JSON.stringify({
      classificationEnabled: account.classificationEnabled,
      trashRetentionDays: account.trashRetentionDays,
      outOfOfficeFollowsSystem: account.outOfOfficeFollowsSystem,
    }),
  );
  if (
    account.classificationEnabled !== false ||
    account.trashRetentionDays !== null ||
    account.outOfOfficeFollowsSystem
  )
    throw new Error('account-automated-writers-enabled');
  writeFileSync(
    join(run.root, 'selected-account-private.json'),
    JSON.stringify({
      accountId: account.accountId,
      email: account.emailAddress,
      selectedVia: 'interactive-google-consent',
      bodySelection: 'newest-inbox',
      limit: 10,
    }),
    { mode: 0o600 },
  );
  // Explicit one-shot sync; no generic cron, outbox, trash-retention or classifier job is run.
  occ(server, ['mail:account:sync', String(account.accountId)]);
  const boxesResponse = request(`/index.php/apps/mail/api/mailboxes?accountId=${account.accountId}`);
  const boxes = boxesResponse.data as { mailboxes?: { databaseId: number; name: string }[] };
  const inbox = boxes.mailboxes?.find((b) => b.name.toUpperCase() === 'INBOX');
  if (!inbox) throw new Error('inbox-unavailable');
  const listingPath = `/index.php/apps/mail/api/messages?mailboxId=${inbox.databaseId}&limit=10&view=singleton`;
  const listResponse = request(listingPath);
  if (listResponse.status !== 200 || !Array.isArray(listResponse.data)) throw new Error('message-list-unavailable');
  const list = listResponse.data as { databaseId: number; flags: unknown; dateInt: number }[];
  const contentDir = join(run.root, 'real-content');
  mkdirSync(contentDir, { mode: 0o700, recursive: true });
  const privateResults: {
    id: number;
    status: number;
    bodyPresent: boolean;
    attachments: { part: string; status: number; bytes: number; sha256: string; declaredSizeMatches: boolean }[];
  }[] = [];
  for (const message of list.slice(0, 10)) {
    const body = request(`/ocs/v2.php/apps/mail/message/${message.databaseId}?format=json`);
    const data = body.data as { ocs?: { data?: { body?: string; attachments?: { id: string; size: number }[] } } };
    if (body.status !== 200) {
      privateResults.push({ id: message.databaseId, status: body.status, bodyPresent: false, attachments: [] });
      continue;
    }
    writeFileSync(join(contentDir, `${message.databaseId}.json`), body.bytes, { mode: 0o600 });
    const item = {
      id: message.databaseId,
      status: body.status,
      bodyPresent: typeof data.ocs?.data?.body === 'string',
      attachments: [] as (typeof privateResults)[number]['attachments'],
    };
    for (const part of data.ocs?.data?.attachments ?? []) {
      const file = request(
        `/index.php/apps/mail/api/messages/${message.databaseId}/attachment/${encodeURIComponent(part.id)}`,
      );
      const opaque = createHash('sha256').update(`${message.databaseId}:${part.id}`).digest('hex');
      if (file.status === 200) writeFileSync(join(contentDir, opaque), file.bytes, { mode: 0o600 });
      item.attachments.push({
        part: part.id,
        status: file.status,
        bytes: file.bytes.length,
        sha256: createHash('sha256').update(file.bytes).digest('hex'),
        declaredSizeMatches: file.status === 200 && file.bytes.length === part.size,
      });
    }
    privateResults.push(item);
  }
  const after = request(listingPath).data as { databaseId: number; flags: unknown }[];
  const stable =
    Array.isArray(after) &&
    list.every(
      (before) =>
        JSON.stringify(before.flags) === JSON.stringify(after.find((a) => a.databaseId === before.databaseId)?.flags),
    );
  writeFileSync(join(run.root, 'real-results-private.json'), JSON.stringify(privateResults, null, 2), { mode: 0o600 });
  const files = privateResults.flatMap((x) => x.attachments);
  const report = {
    schema: 1,
    runId: run.id,
    nextcloud: '35.0.0',
    lane: 'nextcloud',
    evidence: 'real-gmail-acquisition-smoke',
    selectedMessages: privateResults.length,
    bodiesRead: privateResults.filter((x) => x.status === 200 && x.bodyPresent).length,
    attachmentsRead: files.filter((f) => f.status === 200).length,
    attachmentBytes: files.filter((f) => f.status === 200).reduce((a, b) => a + b.bytes, 0),
    declaredAttachmentSizesMatch: files.length ? files.every((f) => f.declaredSizeMatches) : null,
    attachmentEvidence: files.length ? 'executed' : 'not-run-no-attachments-in-selected-set',
    classificationEnabledBeforeProbe: false,
    cachedFlagsUnchanged: stable,
    independentProviderParity: 'not-run',
    upstreamFlagsIndependentVerification: 'not-run',
    adoption: 'reject-offline-gate',
  };
  writeFileSync(join(run.root, 'real-summary.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
}
main().catch((error) => {
  console.error(
    error instanceof Error && /^[a-z-]+$/.test(error.message) ? error.message : 'real-probe-failed-private-diagnostics',
  );
  process.exitCode = 1;
});
