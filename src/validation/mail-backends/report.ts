export type StageStatus = 'pass' | 'fail' | 'unsupported' | 'unavailable' | 'not-run' | 'blocked-by-gate';
export type Lane = 'brief-gmail' | 'brief-apple-mail' | 'nextcloud';
export interface StageResult {
  lane: Lane;
  stage: 'interface' | 'fidelity' | 'recovery' | 'offline' | 'retention' | 'scale' | 'real';
  status: StageStatus;
  executed: boolean;
  observations: number;
  // Codes, never free-form provider errors, paths, subjects or addresses.
  reason: 'none' | 'prerequisite' | 'consent' | 'gate-failed' | 'mismatch' | 'harness-fault' | 'upstream-required';
}
const statuses: StageStatus[] = ['pass', 'fail', 'unsupported', 'unavailable', 'not-run', 'blocked-by-gate'];
const lanes: Lane[] = ['brief-gmail', 'brief-apple-mail', 'nextcloud'];
const stages: StageResult['stage'][] = ['interface', 'fidelity', 'recovery', 'offline', 'retention', 'scale', 'real'];
const reasons: StageResult['reason'][] = [
  'none',
  'prerequisite',
  'consent',
  'gate-failed',
  'mismatch',
  'harness-fault',
  'upstream-required',
];

/** Allowlist serialization drops all unrecognized fields, including raw diagnostics. */
export function sanitizedStage(input: StageResult): StageResult {
  if (
    !lanes.includes(input.lane) ||
    !stages.includes(input.stage) ||
    !statuses.includes(input.status) ||
    !reasons.includes(input.reason) ||
    typeof input.executed !== 'boolean' ||
    !Number.isSafeInteger(input.observations) ||
    input.observations < 0
  )
    throw new Error('invalid-stage');
  if (['pass', 'fail', 'unsupported'].includes(input.status) && (!input.executed || input.observations === 0))
    throw new Error('missing-evidence');
  if (['not-run', 'blocked-by-gate'].includes(input.status) && (input.executed || input.observations !== 0))
    throw new Error('contradictory-stage');
  return {
    lane: input.lane,
    stage: input.stage,
    status: input.status,
    executed: input.executed,
    observations: input.observations,
    reason: input.reason,
  };
}

export function verdict(results: StageResult[]): 'reject' | 'inconclusive' {
  const checked = results.map(sanitizedStage);
  // Adoption is deliberately impossible until the full mandatory-gate evaluator exists.
  return checked.some(
    (r) =>
      r.lane === 'nextcloud' && r.reason !== 'harness-fault' && (r.status === 'fail' || r.status === 'unsupported'),
  )
    ? 'reject'
    : 'inconclusive';
}

export interface StudyReport {
  schema: 1;
  runId: string;
  baseline: string;
  corpus: 'mail-comparison-v1';
  dependencies: { nextcloud: string; mail: string; node: string };
  environment: { platform: 'darwin' | 'linux'; architecture: 'arm64' | 'x64' };
  stages: StageResult[];
  measurements: {
    lane: Lane;
    metric: 'import-ms' | 'detail-p50-ms' | 'detail-p95-ms' | 'rss-bytes' | 'disk-bytes';
    samples: number[];
  }[];
}
/** One value-free final-report boundary; detailed private findings never pass through it. */
export function sanitizedReport(input: StudyReport): StudyReport & { verdict: 'reject' | 'inconclusive' } {
  if (
    input.schema !== 1 ||
    !/^[a-f0-9-]{36}$/.test(input.runId) ||
    !/^[a-f0-9]{40}$/.test(input.baseline) ||
    input.corpus !== 'mail-comparison-v1'
  )
    throw new Error('invalid-report');
  const version = (v: string) => {
    if (!/^v?\d+\.\d+\.\d+$/.test(v)) throw new Error('invalid-version');
    return v;
  };
  if (
    !['darwin', 'linux'].includes(input.environment.platform) ||
    !['arm64', 'x64'].includes(input.environment.architecture)
  )
    throw new Error('invalid-environment');
  const stages = input.stages.map(sanitizedStage);
  const measurements = input.measurements.map((m) => {
    if (
      !lanes.includes(m.lane) ||
      !['import-ms', 'detail-p50-ms', 'detail-p95-ms', 'rss-bytes', 'disk-bytes'].includes(m.metric) ||
      !Array.isArray(m.samples) ||
      !m.samples.length ||
      m.samples.some((n) => !Number.isFinite(n) || n < 0)
    )
      throw new Error('invalid-measurement');
    return { lane: m.lane, metric: m.metric, samples: [...m.samples] };
  });
  return {
    schema: 1,
    runId: input.runId,
    baseline: input.baseline,
    corpus: input.corpus,
    dependencies: {
      nextcloud: version(input.dependencies.nextcloud),
      mail: version(input.dependencies.mail),
      node: version(input.dependencies.node),
    },
    environment: { platform: input.environment.platform, architecture: input.environment.architecture },
    stages,
    measurements,
    verdict: verdict(stages),
  };
}
