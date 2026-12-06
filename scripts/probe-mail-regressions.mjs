import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRun } from '../src/validation/mail-backends/run.ts';
const run = createRun(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
const files = [
  'src/validation/mail-backends',
  'src/connectors/gmail/source-connector.test.ts',
  'src/connectors/gmail/source-client.test.ts',
  'src/connectors/gmail/source-process.test.ts',
  'src/connectors/apple-mail/source-reader.test.ts',
  'src/main/gmailSourceDriver.test.ts',
  'src/main/appleMailSourceDriver.test.ts',
  'src/main/storage/gmailFileStore.test.ts',
  'src/main/storage/appleMailFileStore.test.ts',
  'src/main/gmailCleanup.test.ts',
  'src/main/appleMailCleanup.test.ts',
  'src/main/gmailCrash.test.ts',
  'src/main/appleMailCrash.test.ts',
  'src/index/sourceIngestion.test.ts',
  'src/db/ask/chats.test.ts',
];
const privateReport = join(run.root, 'vitest-private.json');
let exitCode = 0;
try {
  execFileSync(
    'npx',
    [
      'vitest',
      'run',
      ...files,
      '--maxWorkers=1',
      '--no-file-parallelism',
      '--reporter=json',
      `--outputFile=${privateReport}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, maxBuffer: 10 * 1024 * 1024 },
  );
} catch {
  exitCode = 1;
}
const raw = JSON.parse(readFileSync(privateReport, 'utf8'));
const report = {
  schema: 1,
  runId: run.id,
  baseline: run.baseline,
  evidence: 'executed-source-regression-tests-and-validation-fixtures',
  command: 'npx vitest run <listed files> --maxWorkers=1 --no-file-parallelism',
  files,
  total: raw.numTotalTests,
  passed: raw.numPassedTests,
  failed: raw.numFailedTests,
  results: raw.testResults.map((file) => ({
    file: relative(process.cwd(), file.name),
    assertions: file.assertionResults.map((a) => ({ title: a.fullName, status: a.status })),
  })),
  nextcloudRecovery: 'blocked-by-offline-gate-no-reconciliation-layer-built',
};
writeFileSync('docs/validation/nextcloud-mail-regressions.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed }));
process.exitCode = exitCode;
