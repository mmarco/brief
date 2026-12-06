/**
 * The proxy the helper uses to reach Slack (add-slack-source, corporate
 * networks): main asks Electron's session (system settings, PAC files) for the
 * proxy of https://slack.com and hands the helper `HTTPS_PROXY`. Go verifies
 * TLS through the macOS trust store, so an employer's inspection root works.
 * An authenticating proxy Go cannot use reports offline (TODOS.md).
 */

/** `PROXY host:port; DIRECT` → `http://host:port`; DIRECT or nothing usable → undefined. */
export function proxyUrlFromPac(pac: string): string | undefined {
  for (const entry of pac
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [kind, hostPort] = entry.split(/\s+/, 2) as [string, string | undefined];
    const upper = kind.toUpperCase();
    if (upper === 'DIRECT') return undefined;
    if (
      (upper === 'PROXY' || upper === 'HTTPS' || upper === 'HTTP') &&
      hostPort &&
      /^[A-Za-z0-9.-]+:\d{1,5}$/.test(hostPort)
    )
      return `${upper === 'HTTPS' ? 'https' : 'http'}://${hostPort}`;
  }
  return undefined;
}

/** Resolve through a session-like object (Electron's `session.defaultSession`). */
export async function resolveSlackProxy(
  session: { resolveProxy(url: string): Promise<string> } | null | undefined,
): Promise<string | undefined> {
  if (!session) return undefined;
  try {
    return proxyUrlFromPac(await session.resolveProxy('https://slack.com'));
  } catch {
    return undefined;
  }
}
