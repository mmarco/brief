export const TEAMS_NOTES_ID = '48:notes';
/** Status of Teams history for one held Microsoft account. Outlook Mail has a separate lifecycle. */
export interface TeamsSourceState {
  accountKey: string;
  state: 'off' | 'importing' | 'connected' | 'paused' | 'interrupted' | 'reconnect-needed' | 'disconnected-retained';
  generation: number;
  enabled: boolean;
  lastSuccessAt: number | null;
  errorCode: string | null;
  conversationCount: number;
  messageCount: number;
  /** The selected conversations that Brief can still read. */
  selectedCount: number;
  /**
   * The selected conversations whose history is complete for the current import window: a page reached the window
   * start, or Teams reported no older message (import-full-teams-history, design decision 6).
   */
  completeCount: number;
  historyReady: boolean;
  browserCatalog?: boolean;
  browserSignInNeeded?: boolean;
  /** The next scheduled history check. Absent when no check is scheduled. */
  nextCheckAt?: number;
}
