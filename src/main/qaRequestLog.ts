import { appendFileSync } from 'node:fs';

type Fetch = typeof fetch;

/**
 * Dev-only request counter for real-source acceptance runs
 * (docs/validation/continuous-source-ingestion.md, docs/validation/outlook-mail-source-storage.md). With
 * BRIEF_QA_REQUEST_LOG set in a dev launch, each provider request appends
 * `<unix ms> <source> <host> <METHOD> <status|failed>` to that file once it is answered (the time is when it was sent).
 * Never a path, query, id or token: Google Calendar paths carry calendar ids, and Graph queries can carry addresses.
 */
export function qaRequestLogPath(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.BRIEF_DEV_PROJECT_DIR && env.BRIEF_QA_REQUEST_LOG ? env.BRIEF_QA_REQUEST_LOG : null;
}

/** The request's method as a plain token (GET, POST, …); anything else is OTHER, so nothing free-form is written. */
function methodOf(input: Parameters<Fetch>[0], init: Parameters<Fetch>[1]): string {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  return /^[A-Z]{1,16}$/.test(method) ? method : 'OTHER';
}

export function countingFetch(source: string, base: Fetch = fetch, env: NodeJS.ProcessEnv = process.env): Fetch {
  const path = qaRequestLogPath(env);
  if (!path) return base;
  return async (input, init) => {
    const sent = Date.now();
    let host = 'unknown';
    try {
      host = new URL(input instanceof Request ? input.url : String(input)).host;
    } catch {
      /* keep unknown */
    }
    const method = methodOf(input, init);
    const record = (outcome: string): void => {
      try {
        appendFileSync(path, `${sent} ${source} ${host} ${method} ${outcome}\n`, { mode: 0o600 });
      } catch {
        /* counting never fails a request */
      }
    };
    let response: Response;
    try {
      response = await base(input, init);
    } catch (error) {
      record('failed');
      throw error;
    }
    record(String(response.status));
    return response;
  };
}
