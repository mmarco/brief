/** Destructive only to an account created by this fixture-only probe, never to IMAP. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { docker, occ } from './provision';
import { resourceName, verifyRun, type RunManifest } from './run';
const run = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as RunManifest;
verifyRun(run);
if (JSON.parse(readFileSync(join(run.root, 'mode.json'), 'utf8')).mode !== 'fixture')
  throw new Error('fixture-required');
const server = resourceName(run, 'server');
const counts = (id: number) =>
  JSON.parse(
    docker([
      'exec',
      server,
      'php',
      '-r',
      `$d=new SQLite3('/var/www/html/data/nextcloud.db',SQLITE3_OPEN_READONLY);echo json_encode(['accounts'=>$d->querySingle('SELECT COUNT(*) FROM oc_mail_accounts'),'selectedAccount'=>$d->querySingle('SELECT COUNT(*) FROM oc_mail_accounts WHERE id=${id}'),'selectedMailboxes'=>$d->querySingle('SELECT COUNT(*) FROM oc_mail_mailboxes WHERE account_id=${id}'),'messages'=>$d->querySingle('SELECT COUNT(*) FROM oc_mail_messages'),'recipients'=>$d->querySingle('SELECT COUNT(*) FROM oc_mail_recipients')]);`,
    ]),
  ) as { accounts: number; selectedAccount: number; selectedMailboxes: number; messages: number; recipients: number };
const cleanup = () => {
  const jobs = JSON.parse(occ(server, ['background-job:list', '--output=json'])) as { id: string; class: string }[];
  const job = jobs.find((j) => j.class === 'OCA\\Mail\\BackgroundJob\\CleanupJob');
  if (!job) throw new Error('cleanup-job-unavailable');
  occ(server, ['background-job:execute', '--force-execute', job.id]);
};
cleanup();
const created = occ(server, [
  'mail:account:create',
  'probe',
  'Retention fixture',
  'retention@fixture.test',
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
const id = Number(created.match(/Account (\d+)/)?.[1]);
if (!Number.isSafeInteger(id) || id < 1) throw new Error('fixture-account-create');
writeFileSync(join(run.root, 'retention-owned-account.json'), JSON.stringify({ id }), { mode: 0o600 });
let removed = false;
try {
  occ(server, ['mail:account:sync', String(id)]);
  const before = counts(id);
  if (before.selectedAccount !== 1 || before.messages < 2) throw new Error('fixture-retention-sync');
  occ(server, ['mail:account:delete', String(id)]);
  removed = true;
  const immediatelyAfterDelete = counts(id);
  cleanup();
  const after = counts(id);
  const upstream = docker([
    'exec',
    server,
    'php',
    '-r',
    '$s=fsockopen("imap",3143,$e,$m,10);stream_set_timeout($s,10);fgets($s);fwrite($s,"a LOGIN fixture fixture\\r\\n");while(($l=fgets($s))!==false&&!str_starts_with($l,"a ")){}fwrite($s,"b STATUS INBOX (MESSAGES)\\r\\n");$n=null;while(($l=fgets($s))!==false){if(preg_match("/MESSAGES ([0-9]+)/",$l,$v))$n=(int)$v[1];if(str_starts_with($l,"b "))break;}fclose($s);echo json_encode(["messages"=>$n]);',
  ]);
  const provider = JSON.parse(upstream) as { messages: number };
  const pass =
    after.selectedAccount === 0 &&
    after.selectedMailboxes === 0 &&
    after.accounts === before.accounts - 1 &&
    after.messages === before.messages - 1 &&
    provider.messages === 1;
  const report = {
    schema: 1,
    runId: run.id,
    evidence: 'fixture-secondary-account-delete-and-shipped-cleanup-job',
    before,
    immediatelyAfterDelete,
    after,
    upstreamMessages: provider.messages,
    status: pass ? 'pass' : 'fail',
    keepMode: 'unsupported-as-complete-offline-archive',
    residuals: {
      localOutgoingRows: 'not-created',
      downloadedImapArchive: 'not-provided',
      logs: 'not-erased',
      vmDiskBlocks: 'not-securely-erased',
      externalBackups: 'not-inspected',
    },
    unaffectedPrimaryAccountPreserved: after.accounts === 1 && after.messages === 1,
  };
  writeFileSync(join(run.root, 'retention.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
} finally {
  if (!removed) occ(server, ['mail:account:delete', String(id)]);
}
