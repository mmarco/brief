import type { MicrosoftSource } from '../../shared/web/microsoft.js';

export const MICROSOFT_SIGN_IN_SCOPES = ['openid', 'profile', 'offline_access', 'User.Read'] as const;
export const MICROSOFT_SOURCE_SCOPES: Record<MicrosoftSource, readonly string[]> = { 'outlook-mail': ['Mail.Read'] };
export const MICROSOFT_MAIL_WRITE_SCOPES = ['Mail.ReadWrite', 'Mail.Send'] as const;
/**
 * Star sync (complete-uat-ws03-chat-threads-stars D7): the Outlook flag of a message the user stars. Mail.ReadWrite
 * alone, so a compose grant (MICROSOFT_MAIL_WRITE_SCOPES) already holds it and star sync never asks to send.
 */
export const MICROSOFT_STAR_WRITE_SCOPES = ['Mail.ReadWrite'] as const;

const OIDC = new Set(['openid', 'profile', 'offline_access', 'email']);

export function graphScope(scope: string): string {
  return OIDC.has(scope) ? scope : `https://graph.microsoft.com/${scope}`;
}

/** One source's consent: its own read scope plus sign-in basics, never another source's (D134). */
export function scopesFor(source: MicrosoftSource): string[] {
  return [...MICROSOFT_SIGN_IN_SCOPES, ...MICROSOFT_SOURCE_SCOPES[source]].map(graphScope);
}

export function mailWriteScopes(): string[] {
  return [...MICROSOFT_SIGN_IN_SCOPES, ...MICROSOFT_MAIL_WRITE_SCOPES].map(graphScope);
}
const normalize = (scope: string) => scope.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase();
const holds = (wanted: readonly string[], scopes: readonly string[]): boolean =>
  wanted.every((w) => scopes.some((scope) => normalize(scope) === normalize(w)));
export function hasMailWriteScopes(scopes: readonly string[]): boolean {
  return holds(MICROSOFT_MAIL_WRITE_SCOPES, scopes);
}

export function starWriteScopes(): string[] {
  return [...MICROSOFT_SIGN_IN_SCOPES, ...MICROSOFT_STAR_WRITE_SCOPES].map(graphScope);
}
/** Whether a token's scopes allow star sync; a compose grant does. */
export function hasStarWriteScopes(scopes: readonly string[]): boolean {
  return holds(MICROSOFT_STAR_WRITE_SCOPES, scopes);
}
