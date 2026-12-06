import type { MicrosoftConsentState } from '../../shared/web/microsoft.js';
import { MicrosoftAuthError } from './authPort.js';

const ADMIN = new Set(['AADSTS90094', 'AADSTS90095', 'AADSTS900941']);
const RECONNECT = new Set([
  'invalid_grant',
  'AADSTS700082',
  'AADSTS50173',
  'AADSTS50076',
  'AADSTS50079',
  'AADSTS53003',
]);
/** OAuth and MSAL-local errors that mean the held sign-in no longer works, whatever AADSTS code came with them. */
const RECONNECT_ERRORS = new Set([
  'invalid_grant',
  'interaction_required',
  'refresh_token_expired',
  'no_tokens_found',
  'no_account_in_silent_flow',
]);
/** D135's explicit permission-missing answers: the user declined, or the scope is not granted. */
const DECLINED = new Set(['access_denied', 'AADSTS65004']);

/**
 * Whether Microsoft's answer is one of D135's known refusals (admin approval, a rejected or expired sign-in, a
 * decline), as opposed to a failure that says nothing about the grant (server_error, temporarily_unavailable, an
 * unknown or network failure), which a token renewal treats as transient and never records as a state.
 */
export function isKnownRefusal(error: unknown): boolean {
  if (!(error instanceof MicrosoftAuthError)) return false;
  return (
    ADMIN.has(error.code) ||
    RECONNECT.has(error.code) ||
    RECONNECT_ERRORS.has(error.error) ||
    error.claims !== null ||
    DECLINED.has(error.code) ||
    DECLINED.has(error.error)
  );
}

/** The one mapping from a Microsoft refusal to the state its app row shows (D135). Never retried by Brief. */
export function consentStateOf(error: unknown): MicrosoftConsentState {
  if (!(error instanceof MicrosoftAuthError)) return 'permission-missing';
  if (ADMIN.has(error.code)) return 'admin-approval-needed';
  if (RECONNECT_ERRORS.has(error.error) || RECONNECT.has(error.code) || error.claims !== null)
    return 'reconnect-needed';
  return 'permission-missing';
}
