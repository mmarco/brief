/** Real API comparison of the already selected NC sample, no additional mailbox body scan. */
import { chmodSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { docker } from './provision';
import { resourceName, verifyRun, type RunManifest } from './run';
import { mapGmailSource, validateGmailResource } from '../../connectors/gmail/source-mapper';
import { toMarkdown } from '../../shared/node/markdown';
const run = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as RunManifest;
verifyRun(run);
if (JSON.parse(readFileSync(join(run.root, 'mode.json'), 'utf8')).mode !== 'real-setup')
  throw new Error('real-mode-required');
const selection = JSON.parse(readFileSync(join(run.root, 'selected-account-private.json'), 'utf8')) as {
  accountId: number;
  email: string;
  limit: number;
};
if (selection.limit !== 10) throw new Error('selection-limit');
const results = JSON.parse(readFileSync(join(run.root, 'real-results-private.json'), 'utf8')) as { id: number }[];
type NcMessage = {
  messageId: string;
  body: string;
  hasHtmlBody: boolean;
  subject: string;
  dateInt: number;
  flags: Record<string, boolean>;
  attachments: unknown[];
  inlineAttachments: unknown[];
};
const messages = results.map((m) => ({
  ncId: m.id,
  data: (
    JSON.parse(readFileSync(join(run.root, 'real-content', `${m.id}.json`), 'utf8')) as { ocs: { data: NcMessage } }
  ).ocs.data,
}));
const input = join(run.root, 'reference-selection-private.json'),
  output = join(run.root, 'gmail-reference-private.json');
writeFileSync(
  input,
  JSON.stringify({
    accountId: selection.accountId,
    messages: messages.map((m) => ({ ncId: m.ncId, rfc: m.data.messageId })),
  }),
  { mode: 0o600 },
);
const server = resourceName(run, 'server');
try {
  if (!process.argv.includes('--reuse-capture')) {
    docker(['cp', input, `${server}:/tmp/brief-reference-selection.json`]);
    docker(['cp', resolve('src/validation/mail-backends/gmail-reference.php'), `${server}:/tmp/brief-reference.php`]);
    docker(['exec', server, 'php', '/tmp/brief-reference.php']);
    docker(['cp', `${server}:/tmp/brief-reference-private.json`, output]);
    chmodSync(output, 0o600);
  }
  const captures = JSON.parse(readFileSync(output, 'utf8')) as {
    ncId: number;
    status: string;
    resource?: { id: string };
    httpStatus?: number;
    rawBytesComparable?: boolean;
    rawBytesEqual?: boolean | null;
    rawBytesEqualAfterCRLF?: boolean | null;
  }[];
  const comparisons = captures.map((capture, index) => {
    if (capture.status !== 'matched' || !capture.resource)
      return { sample: index + 1, status: 'unavailable', httpStatus: capture.httpStatus ?? null };
    const nc = messages.find((m) => m.ncId === capture.ncId)!.data;
    const payload = mapGmailSource(validateGmailResource(capture.resource, capture.resource.id), {
      selfEmail: selection.email,
      workDomains: [],
    });
    return {
      sample: index + 1,
      status: 'executed',
      identity: 'unique-rfc-id-match-no-forced-deduplication',
      subjectEqual: nc.subject === payload.title,
      rawBodyEqual: nc.body === payload.body,
      normalizedBodyEqual:
        toMarkdown(nc.body, { format: nc.hasHtmlBody ? 'html' : 'text' }) ===
        toMarkdown(payload.body, { format: payload.bodyFormat }),
      sentDateEqual: nc.dateInt * 1000 === payload.sentAt,
      receivedDateEqual: nc.dateInt * 1000 === payload.receivedAt,
      ncBodyIsDisplaySanitized: true,
      rawBytesComparable: capture.rawBytesComparable ?? false,
      rawBytesEqual: capture.rawBytesEqual ?? null,
      rawBytesEqualAfterCRLF: capture.rawBytesEqualAfterCRLF ?? null,
      providerAttachmentCount: payload.attachments.filter((a) => a.bodyFormat === null).length,
      ncAttachmentCount: nc.attachments.length + nc.inlineAttachments.length,
      flagsSameAsEarlierNcCapture: nc.flags.seen === !payload.labels.includes('UNREAD'),
    };
  });
  const report = {
    schema: 1,
    runId: run.id,
    evidence: 'live-gmail-api-reference-under-existing-nc-consent',
    selected: messages.length,
    comparisons,
    transport: 'Gmail REST reference and current Brief source mapper; not a live gog-process import',
    captureTiming: 'reference fetched after NC sample; flag changes may be concurrent',
    attachments: 'no-new-attachment-body-fetches',
    grant: 'existing-NC-grant-token-never-exported',
  };
  writeFileSync(join(run.root, 'gmail-reference-summary.json'), JSON.stringify(report, null, 2) + '\n', {
    mode: 0o600,
  });
  writeFileSync('docs/validation/nextcloud-mail-real-reference.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  docker([
    'exec',
    server,
    'rm',
    '-f',
    '/tmp/brief-reference-selection.json',
    '/tmp/brief-reference.php',
    '/tmp/brief-reference-private.json',
  ]);
  unlinkSync(input);
}
