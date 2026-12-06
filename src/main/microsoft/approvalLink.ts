import type { MicrosoftSource } from '../../shared/web/microsoft.js';
import { graphScope, MICROSOFT_SOURCE_SCOPES, MICROSOFT_MAIL_WRITE_SCOPES } from './scopes.js';

/**
 * The organization's admin-consent address for exactly one source's read scope (D135). No credential, ever.
 * `withSignIn` adds User.Read for a tenant that blocks sign-in itself; its tenant is then 'organizations' (unknown).
 */
export function approvalLink(tenantId: string, source: MicrosoftSource, clientId: string, withSignIn = false): string {
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/v2.0/adminconsent`);
  url.searchParams.set('client_id', clientId);
  const scopes = [...(withSignIn ? ['User.Read'] : []), ...MICROSOFT_SOURCE_SCOPES[source]];
  url.searchParams.set('scope', scopes.map(graphScope).join(' '));
  url.searchParams.set('redirect_uri', 'http://localhost');
  return url.toString();
}

export function mailWriteApprovalLink(tenantId: string, clientId: string): string {
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/v2.0/adminconsent`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('scope', MICROSOFT_MAIL_WRITE_SCOPES.map(graphScope).join(' '));
  url.searchParams.set('redirect_uri', 'http://localhost');
  return url.toString();
}
