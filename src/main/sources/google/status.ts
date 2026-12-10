/**
 * The Google rows' fixed status texts (task 12.4): Gmail, Google Calendar, Google Contacts and Google Drive share each
 * Google account's sign-in, so they share this module. A failure of a run has no text here: its row reads the recorded
 * outcome from the sync status and the text from the catalog (`googleFailureMessage`, make-source-imports-resilient
 * 4.4, 5.4, 6.3, 7.5).
 */
/** One Google sign-in at a time (add-multiple-google-accounts). */
export const GOOGLE_SIGN_IN_IN_PROGRESS = 'A Google sign-in is already in progress. Finish or cancel it first.';
