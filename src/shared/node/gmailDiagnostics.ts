/** Closed Gmail transport facts. Never carry provider prose, identifiers or credentials. */
const OPERATIONS = [
  'unknown',
  'messages.get',
  'messages.search',
  'star',
  'getProfile',
  'search',
  'searchMessages',
  'getMessage',
  'getAttachment',
  'getThread',
  'listHistory',
  'listLabels',
  'history',
  'labels',
  'send',
  'drafts.list',
  'drafts.get',
  'drafts.create',
  'drafts.update',
  'drafts.delete',
  'drafts.send',
  'messages.modify',
] as const;
const REASONS = [
  'unclassified',
  'rate-limit',
  'per-minute-quota',
  'concurrency-limit',
  'server-error',
  'missing-scope',
  'api-disabled',
  'domain-policy',
  'permission-denied',
  'daily-limit',
] as const;
export interface GmailFailureDiagnostic {
  status: number;
  exitCode: number | null;
  operation: (typeof OPERATIONS)[number];
  reason: (typeof REASONS)[number];
  attempts: number;
  retryAfterMs: number;
}
export function gmailOperation(value: string, args: readonly string[] = []): GmailFailureDiagnostic['operation'] {
  const methods: Record<string, string> = {
    'users.getProfile': 'getProfile',
    'users.messages.list': 'searchMessages',
    'users.messages.get': 'messages.get',
    'users.messages.attachments.get': 'getAttachment',
    'users.threads.get': 'getThread',
    'users.history.list': 'listHistory',
    'users.labels.list': 'listLabels',
  };
  const helperRead =
    args[0] === 'gmail'
      ? ({ raw: 'messages.get', attachment: 'getAttachment' } as Record<string, string>)[args[1] ?? '']
      : undefined;
  const name =
    args[0] === 'api' && args[1] === 'call' && args[2] === 'gmail' && args[3] === 'v1'
      ? methods[args[4] ?? '']
      : (helperRead ?? value.split(/[ (]/, 1)[0]);
  return OPERATIONS.find((op) => op === name) ?? 'unknown';
}
/** Reconstruct a new allowlisted value at each boundary; never spread untrusted input. */
export function safeGmailDiagnostic(value: unknown): GmailFailureDiagnostic | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const x = value as Record<string, unknown>;
  if (
    typeof x.status !== 'number' ||
    !Number.isInteger(x.status) ||
    (x.status !== 0 && (x.status < 100 || x.status > 599))
  )
    return undefined;
  if (
    x.exitCode !== null &&
    (typeof x.exitCode !== 'number' ||
      !Number.isInteger(x.exitCode) ||
      x.exitCode < -2147483648 ||
      x.exitCode > 4294967295)
  )
    return undefined;
  const operation = OPERATIONS.find((op) => op === x.operation);
  const reason = REASONS.find((r) => r === x.reason);
  if (
    !operation ||
    !reason ||
    typeof x.attempts !== 'number' ||
    !Number.isInteger(x.attempts) ||
    x.attempts < 0 ||
    x.attempts > 64
  )
    return undefined;
  if (
    typeof x.retryAfterMs !== 'number' ||
    !Number.isFinite(x.retryAfterMs) ||
    x.retryAfterMs < 0 ||
    x.retryAfterMs > 86400000
  )
    return undefined;
  return {
    status: x.status,
    exitCode: x.exitCode as number | null,
    operation,
    reason,
    attempts: x.attempts,
    retryAfterMs: x.retryAfterMs,
  };
}
