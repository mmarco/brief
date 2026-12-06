import { readFileSync, writeFileSync } from 'node:fs';
import { sanitizedReport, type StudyReport, type StageResult } from './report';
const read = (name: string) => JSON.parse(readFileSync(`docs/validation/nextcloud-mail-${name}.json`, 'utf8'));
const gate = read('gate') as { runId: string; baseline: string };
const scale = read('scale') as {
  results: { lane: 'gmail' | 'apple-mail'; observations: { fullImportAndFilesMs: number }[] }[];
};
const stage = (
  lane: StageResult['lane'],
  name: StageResult['stage'],
  status: StageResult['status'],
  observations: number,
  reason: StageResult['reason'],
): StageResult => ({
  lane,
  stage: name,
  status,
  observations,
  executed: !['not-run', 'blocked-by-gate'].includes(status),
  reason,
});
const input: StudyReport = {
  schema: 1,
  runId: gate.runId,
  baseline: gate.baseline,
  corpus: 'mail-comparison-v1',
  dependencies: { nextcloud: '35.0.0', mail: '5.10.14', node: process.version },
  environment: { platform: 'darwin', architecture: 'arm64' },
  stages: [
    stage('nextcloud', 'interface', 'pass', 4, 'none'),
    stage('nextcloud', 'offline', 'fail', 2, 'upstream-required'),
    stage('nextcloud', 'retention', 'fail', 1, 'mismatch'),
    stage('nextcloud', 'real', 'pass', 10, 'none'),
    stage('nextcloud', 'fidelity', 'blocked-by-gate', 0, 'gate-failed'),
    stage('nextcloud', 'recovery', 'blocked-by-gate', 0, 'gate-failed'),
    stage('nextcloud', 'scale', 'blocked-by-gate', 0, 'gate-failed'),
    stage('brief-gmail', 'fidelity', 'unavailable', 1, 'harness-fault'),
    stage('brief-apple-mail', 'fidelity', 'fail', 1, 'mismatch'),
    stage('brief-gmail', 'offline', 'pass', 1, 'none'),
    stage('brief-apple-mail', 'offline', 'pass', 1, 'none'),
    stage('brief-gmail', 'scale', 'pass', 12, 'none'),
    stage('brief-apple-mail', 'scale', 'pass', 12, 'none'),
    stage('brief-apple-mail', 'real', 'pass', 7, 'none'),
  ],
  measurements: (['gmail', 'apple-mail'] as const).map((lane) => ({
    lane: lane === 'gmail' ? 'brief-gmail' : 'brief-apple-mail',
    metric: 'import-ms',
    samples: scale.results
      .filter((r) => r.lane === lane)
      .flatMap((r) => r.observations.map((o) => o.fullImportAndFilesMs)),
  })),
};
writeFileSync(
  'docs/validation/nextcloud-mail-summary.json',
  JSON.stringify(
    {
      ...sanitizedReport(input),
      sourceVerdicts: { gmail: 'reject-complete-datastore', appleMail: 'reject-complete-datastore' },
      onlineRawProxy: 'plausible-not-adopted',
    },
    null,
    2,
  ) + '\n',
);
