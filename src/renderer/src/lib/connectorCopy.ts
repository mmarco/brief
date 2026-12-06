/**
 * Per-connector Settings copy (Inc 12). Apple connectors are keyed on a macOS
 * TCC grant; Gmail on a Google OAuth token. The generic strings assumed TCC
 * vocabulary ("permission denied", "revoke macOS access"), which reads wrong
 * for an OAuth connector. Pure module so the copy is unit-testable without a DOM.
 */
import type { ConnectorState } from '../../../shared/web/types.js';
import { DESCRIPTOR_CONNECTOR_LABELS } from '../../../shared/web/sourceDescriptors.js';

export const CONNECTOR_LABEL: Partial<Record<string, string>> = DESCRIPTOR_CONNECTOR_LABELS;

export interface ConnectorCopy {
  deniedPill: string;
  disconnectConfirm: string;
  revokeLink: string;
  /** Shown under the row; `hintWhen` gates it on another connector's status. */
  hint?: string;
  hintWhen?: { connectorId: string; status: ConnectorState['status'] };
}

/** What a connector says differently from the generic macOS copy. */
const CONNECTOR_COPY: Record<string, Partial<ConnectorCopy>> = {
  'apple-contacts': {
    disconnectConfirm:
      'Disconnect Apple Contacts? Brief deletes imported Apple source cards. Contacts.app, older Brief Contacts and saved chat copies remain untouched. The macOS grant stays until you revoke it in System Settings.',
    hint: 'Existing cards need an explicit Reimport Contacts. Imported Apple cards appear under Apple cards and contribute to consolidated Contacts, Search and Ask.',
  },
  gmail: {
    deniedPill: 'Reconnect needed',
    disconnectConfirm:
      'Disconnect Gmail? Brief deletes its local copy of your Gmail data and revokes its Google access token.',
    revokeLink: 'Review or revoke Google access',
    hint: 'If Gmail and Apple Mail sync the same account, every email shows up twice. Keep only one of them for that account — either skip Gmail here or disconnect Apple Mail.',
    hintWhen: { connectorId: 'apple-mail', status: 'connected' },
  },
  // Each Google account's sign-in serves its Gmail, Google Calendar and Google
  // Contacts (add-multiple-google-accounts).
  'google-calendar': {
    deniedPill: 'Reconnect needed',
    revokeLink: 'Review or revoke Google access',
    hint: "Uses each Google account's sign-in. Imports every calendar you can read in that account: the past 2 years and the next 12 months. Disconnecting an account stops its Gmail, Google Calendar, Google Contacts and Google Drive; other accounts keep importing.",
  },
  'google-contacts': {
    deniedPill: 'Reconnect needed',
    revokeLink: 'Review or revoke Google access',
    hint: "Uses each Google account's sign-in. Only saved Google contacts are imported, as separate source cards.",
  },
  'google-drive': {
    deniedPill: 'Reconnect needed',
    revokeLink: 'Review or revoke Google access',
    hint: 'Drive access is separate for each Google account. Granting it lets Brief list files you can access, including shared files and shared drives. Brief stores only names and metadata locally, sends Search queries to Google while you type to find text inside files, and can request a short-lived preview. It does not import file bodies: Ask reads a file’s text only when you ask about that file, and Brief keeps that text until the file changes or you delete it from Brief.',
  },
  // Only Full Access reads events: a write-only, denied or orphaned grant all
  // read nothing (docs/designs/calendar-data.md, Findings). The pill's tooltip
  // carries main's exact reason.
  'apple-calendar': {
    deniedPill: 'Allow Full Access',
  },
  // add-obsidian-source: each vault folder is read directly, never written.
  obsidian: {
    deniedPill: 'Access needed',
    hint: 'Choose a vault folder (the one that holds .obsidian). Brief reads its notes directly, never changes a file, and checks it about once a minute while open. Notes you excluded in Obsidian stay out.',
  },
  // add-whatsapp-source: each number links as a WhatsApp linked device.
  whatsapp: {
    deniedPill: 'Link again needed',
    hint: 'Each number links as a WhatsApp linked device through wacli, an unofficial client (not affiliated with WhatsApp or Meta). Brief imports direct and group chats in the chosen window and asks your phone for older history while it is online. Import never sends; messages and new groups require your explicit action in Chat.',
  },
  // add-slack-source: each workspace signs in as the user, with their own web session.
  slack: {
    deniedPill: 'Sign in again needed',
    hint: 'How far back the first import of a new workspace reaches. Each workspace keeps its own window, which you can change on its row.',
  },
};

export function connectorLabel(id: string): string {
  return CONNECTOR_LABEL[id] ?? id;
}

export function connectorCopy(id: string): ConnectorCopy {
  const label = connectorLabel(id);
  return {
    deniedPill: 'Permission denied',
    disconnectConfirm:
      `Disconnect ${label}? This clears Brief's local data for this connector. ` +
      `Your macOS access stays granted unless you also revoke it in System Settings.`,
    revokeLink: `Also revoke macOS access for ${label}`,
    ...CONNECTOR_COPY[id],
  };
}

/**
 * The Connect button of a row that is not connected: Reconnect after a revoked
 * grant, "Add Google Calendar" (or "Add Gmail") when the shared Google sign-in
 * lacks this row's scope, Reimport where an Apple source asks for it, else Connect.
 */
export function connectButtonLabel(state: ConnectorState): string {
  if (state.status === 'permission-denied') return 'Reconnect';
  if (state.scopeMissing) return `Add ${connectorLabel(state.id)}`;
  if (state.id === 'apple-contacts' && state.error?.includes('Reimport')) return 'Reimport Contacts';
  if ((state.id === 'apple-mail' || state.id === 'apple-notes') && state.error?.includes('Reimport'))
    return `Reimport ${connectorLabel(state.id)}`;
  return 'Connect';
}

/** Whether a connector's hint applies given the current status list. */
export function shouldShowHint(copy: ConnectorCopy, statuses: readonly ConnectorState[]): boolean {
  if (copy.hint === undefined) return false;
  if (copy.hintWhen === undefined) return true;
  const { connectorId, status } = copy.hintWhen;
  return statuses.some((s) => s.id === connectorId && s.status === status);
}
