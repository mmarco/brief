/** Reproduce orphan-cleanup identity collision only in the disposable fixture instance. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { docker, occ } from './provision';
import { resourceName, verifyRun, type RunManifest } from './run';
const run = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as RunManifest;
verifyRun(run);
if (JSON.parse(readFileSync(join(run.root, 'mode.json'), 'utf8')).mode !== 'fixture')
  throw new Error('fixture-required');
const server = resourceName(run, 'server');
const counts = () =>
  JSON.parse(
    docker([
      'exec',
      server,
      'php',
      '-r',
      `$d=new SQLite3('/var/www/html/data/nextcloud.db',SQLITE3_OPEN_READONLY);$r=$d->query('SELECT mb.account_id account,COUNT(DISTINCT m.id) messages,COUNT(r.id) recipients FROM oc_mail_messages m JOIN oc_mail_mailboxes mb ON mb.id=m.mailbox_id LEFT JOIN oc_mail_recipients r ON r.message_id=m.id GROUP BY mb.account_id ORDER BY mb.account_id');$a=[];while($v=$r->fetchArray(SQLITE3_ASSOC))$a[]=$v;echo json_encode($a);`,
    ]),
  ) as { account: number; messages: number; recipients: number }[];
const cleanup = () => {
  const jobs = JSON.parse(occ(server, ['background-job:list', '--output=json'])) as { id: string; class: string }[];
  const job = jobs.find((j) => j.class === 'OCA\\Mail\\BackgroundJob\\CleanupJob');
  if (!job) throw new Error('cleanup-unavailable');
  occ(server, ['background-job:execute', '--force-execute', job.id]);
};
const created: number[] = [];
try {
  for (let i = 0; i < 4; i++) {
    const output = occ(server, [
      'mail:account:create',
      'probe',
      'Collision fixture',
      `collision-${i}@fixture.test`,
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
    const id = Number(output.match(/Account (\d+)/)?.[1]);
    if (!id) throw new Error('account-create');
    created.push(id);
    writeFileSync(join(run.root, 'collision-owned-accounts.json'), JSON.stringify(created), { mode: 0o600 });
    occ(server, ['mail:account:sync', String(id)]);
  }
  const target = created.at(-1)!,
    before = counts();
  occ(server, ['mail:account:delete', String(target)]);
  created.pop();
  cleanup();
  const after = counts();
  const unaffected = before.filter((a) => a.account !== target);
  const losses = unaffected.filter((a) => after.find((b) => b.account === a.account)?.recipients !== a.recipients);
  const report = {
    schema: 1,
    runId: run.id,
    evidence: 'actual-shipped-cleanup-job-fixture-only',
    deletedAccount: target,
    before,
    after,
    unaffectedParticipantCountsPreserved: losses.length === 0,
    affectedOtherAccounts: losses.length,
    status: losses.length ? 'fail' : 'inconclusive',
    sourceFinding: 'MessageMapper.deleteOrphans reuses message ID array when deleting recipient IDs',
  };
  writeFileSync(join(run.root, 'cleanup-collision.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
} finally {
  for (const id of created) occ(server, ['mail:account:delete', String(id)]);
  cleanup();
}
