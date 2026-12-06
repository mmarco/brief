/** WhatsApp's own status text and failure mapping (add-whatsapp-source). */
import { safeSyncError } from '../../sourceSyncErrors.js';

export const WHATSAPP_LINK_LOST =
  'WhatsApp removed Brief as a linked device. Link again to keep importing; your messages are kept.';
export const WHATSAPP_UNLINK_UNCONFIRMED =
  'WhatsApp could not be reached to unlink Brief. Your phone may still list it under Linked devices; remove it there.';

const MESSAGES: Record<string, string> = {
  'whatsapp-link-lost': WHATSAPP_LINK_LOST,
  'whatsapp-not-linked': WHATSAPP_LINK_LOST,
  'whatsapp-helper-missing': 'The WhatsApp helper (wacli) is not installed. Run `npm run install:wacli`.',
  'whatsapp-schema-drift': 'The WhatsApp helper stored data in a format this Brief does not read. Update Brief.',
  'whatsapp-unreachable': 'WhatsApp could not be reached; Brief will try again.',
  'whatsapp-store-locked': 'The WhatsApp store is busy; Brief will try again.',
};

/** A failed import's row text: a known code's sentence, else the safe code itself. Never helper output. */
export function whatsappFailure(err: unknown): string {
  const { code } = safeSyncError(err);
  return MESSAGES[code] ?? `WhatsApp import failed (${code}).`;
}
