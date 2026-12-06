/**
 * WhatsApp pairing as the window sees it (add-whatsapp-source): main relays
 * each rotating code as an inert module matrix, never the raw payload, and
 * ends with the linked number or a coded failure. Renderer-safe.
 */
export const WHATSAPP_PAIR_ERRORS = [
  'helper-missing',
  'timeout',
  'passkey-required',
  'network',
  'account-mismatch',
  'already-pairing',
  'cleanup-pending',
  'failed',
] as const;
export type WhatsappPairError = (typeof WHATSAPP_PAIR_ERRORS)[number];

export type WhatsappPairingEvent =
  | { pairingId: string; state: 'starting' }
  | { pairingId: string; state: 'code'; modules: boolean[][] }
  /** The phone scanned the code; WhatsApp's first history sync is running (up to 10 minutes). */
  | { pairingId: string; state: 'connected' }
  | { pairingId: string; state: 'linked'; number: string }
  | { pairingId: string; state: 'failed'; error: WhatsappPairError; expectedNumber?: string }
  | { pairingId: string; state: 'cancelled' };

/** What each failure tells the user. One owner of these strings. */
export const WHATSAPP_PAIR_MESSAGES: Record<WhatsappPairError, string> = {
  'helper-missing': 'The WhatsApp helper (wacli) is not installed. Run `npm run install:wacli`, then try again.',
  timeout: 'No phone scanned the code in time. Try again when your phone is at hand.',
  'passkey-required': 'WhatsApp asked for passkey verification, which Brief cannot complete yet. Linking was stopped.',
  network: 'Brief could not reach WhatsApp. Check your connection and try again.',
  'account-mismatch': 'That phone is linked to a different number. Scan with the phone for this account.',
  'already-pairing': 'Another WhatsApp account is being linked. Finish or cancel that first.',
  'cleanup-pending': 'Imported data from this number is still being deleted. Try again when that finishes.',
  failed: 'Linking did not finish. Try again.',
};

/** Shown before the first code (spec: Pairing is explicit and happens inside Brief). */
export const WHATSAPP_UNOFFICIAL_NOTICE =
  'Brief links through wacli, an unofficial WhatsApp Web client that is not affiliated with WhatsApp or Meta. Linking a device is subject to WhatsApp’s terms.';
export const WHATSAPP_SCAN_STEPS =
  'On your phone, open WhatsApp → Settings → Linked devices → Link a device, then scan this code.';
