/**
 * The Gmail errors that the browser-session client and writers throw and the source connector reads. A failure carries
 * only the closed diagnostic facts of `GmailFailureDiagnostic`, never provider text or identifiers.
 */
import { gmailOperation, safeGmailDiagnostic, type GmailFailureDiagnostic } from '../../shared/node/gmailDiagnostics';

export class GmailApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly gmailDiagnostic: GmailFailureDiagnostic;
  constructor(status: number, body: unknown, what: string, diagnostic?: GmailFailureDiagnostic) {
    super(`Gmail ${what} failed: ${errorMessageOf(body) ?? `HTTP ${status}`}`);
    this.name = 'GmailApiError';
    this.status = status;
    this.body = body;
    this.gmailDiagnostic = diagnostic ?? gmailFailureDiagnostic(what, { status, body });
  }
}

/** Only genuine throttling, with safe response facts instead of raw provider output. */
export class GmailRateLimitError extends Error {
  readonly retryAfterMs: number;
  constructor(
    what: string,
    _detail?: string,
    readonly gmailDiagnostic?: GmailFailureDiagnostic,
  ) {
    super(`Gmail rate limit: gave up on ${gmailOperation(what)} after retries`);
    this.name = 'GmailRateLimitError';
    this.retryAfterMs = gmailDiagnostic?.retryAfterMs ?? 0;
  }
}

/** The history checkpoint is too old for Gmail to answer: the connector walks the mailbox again. */
export class GmailHistoryExpiredError extends Error {
  constructor() {
    super('Gmail history id is stale; full resync required');
    this.name = 'GmailHistoryExpiredError';
  }
}

const PER_MINUTE_QUOTA_RE = /units per minute|quota exceeded for quota metric|total query cost/i;

/** Closed diagnostic vocabulary: never return provider text or identifiers. */
export function sourceFailureReason(body: unknown): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  if (/userRateLimitExceeded|rateLimitExceeded|User-rate limit exceeded|Rate Limit Exceeded/i.test(text))
    return 'rate-limit';
  if (/insufficientPermissions|insufficient authentication scopes/i.test(text)) return 'missing-scope';
  if (/accessNotConfigured|SERVICE_DISABLED|has not been used in project/i.test(text)) return 'api-disabled';
  if (/domainPolicy|domain policy/i.test(text)) return 'domain-policy';
  if (/forbidden|PERMISSION_DENIED/i.test(text)) return 'permission-denied';
  return 'unclassified';
}

function gmailFailureDiagnostic(what: string, failure: { status: number; body: unknown }): GmailFailureDiagnostic {
  const text = typeof failure.body === 'string' ? failure.body : JSON.stringify(failure.body ?? '');
  const reason =
    failure.status >= 500
      ? 'server-error'
      : /dailyLimitExceeded/i.test(text)
        ? 'daily-limit'
        : /too many concurrent|concurrent requests/i.test(text)
          ? 'concurrency-limit'
          : PER_MINUTE_QUOTA_RE.test(text)
            ? 'per-minute-quota'
            : failure.status === 429
              ? 'rate-limit'
              : sourceFailureReason(failure.body);
  const fallback: GmailFailureDiagnostic = {
    status: 0,
    exitCode: null,
    operation: gmailOperation(what),
    reason: 'unclassified',
    attempts: 0,
    retryAfterMs: 0,
  };
  return (
    safeGmailDiagnostic({
      status: failure.status,
      exitCode: null,
      operation: gmailOperation(what),
      reason,
      attempts: 0,
      retryAfterMs: 0,
    }) ?? fallback
  );
}

function errorMessageOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body.length > 0 ? firstLine(body) : null;
  const err = (body as { error?: { message?: unknown } }).error;
  if (err && typeof err === 'object' && typeof err.message === 'string') return err.message;
  const msg = (body as { message?: unknown }).message;
  return typeof msg === 'string' ? msg : null;
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.slice(0, 300) ?? '';
}
