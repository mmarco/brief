/**
 * WhatsApp pairing failures as the window sees them (add-whatsapp-source, add-browser-session-sources task 9.2): the
 * user pairs in the Brief-owned Chrome window, and Connect answers with one of these messages. A result that binds no
 * number is stated by the connect block from the sign-in progress (clarify-source-connection-settings D2). Renderer-safe.
 */
export const WHATSAPP_PAIR_ERRORS = ['already-pairing', 'cleanup-pending', 'failed'] as const;
export type WhatsappPairError = (typeof WHATSAPP_PAIR_ERRORS)[number];

/** What each failure tells the user. One owner of these strings. */
export const WHATSAPP_PAIR_MESSAGES: Record<WhatsappPairError, string> = {
  'already-pairing': 'Another WhatsApp account is being linked. Finish or cancel that first.',
  'cleanup-pending': 'Imported data from this number is still being deleted. Try again when that finishes.',
  failed: 'Linking did not finish. Try again.',
};
