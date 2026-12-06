/** Account verification independent of any Google service's data permission. */
import { refreshIfNeeded, type FetchImpl, type GmailCredentials, type GmailTokens } from '../../connectors/gmail/auth';
import type { VerifiedAccount } from './googleConnection';

const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

export async function verifyGoogleIdentity(
  tokens: GmailTokens,
  credentials: GmailCredentials,
  signal: AbortSignal,
  fetchImpl: FetchImpl = fetch,
): Promise<VerifiedAccount> {
  const current = await refreshIfNeeded(tokens, credentials, fetchImpl);
  const res = await fetchImpl(USERINFO_URL, {
    method: 'GET',
    headers: { authorization: `Bearer ${current.accessToken}` },
    redirect: 'error',
    signal,
  });
  if (!res.ok) throw new Error(`Google identity check failed (HTTP ${res.status}).`);
  const body: unknown = await res.json();
  if (body === null || typeof body !== 'object') throw new Error('Google identity response is invalid.');
  const identity = body as { sub?: unknown; email?: unknown; email_verified?: unknown };
  if (
    typeof identity.sub !== 'string' ||
    !identity.sub ||
    typeof identity.email !== 'string' ||
    !identity.email ||
    identity.email_verified !== true
  ) {
    throw new Error('Google did not return a verified account email.');
  }
  return { address: identity.email, tokens: current };
}
