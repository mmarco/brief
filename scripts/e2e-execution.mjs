/** Shared by Playwright configs, branch selection and the plain Node runners. */
export const REAL_SPEC = /(?:^|[\\/])(?:qa-real-|manuscript-|sqlite-consumer-real-)[^\\/]*\.spec\.ts$/;
export const ISOLATED_DELIVERY_SPEC =
  /(?:^|[\\/])(?:slack-send-crash|slack-send|whatsapp-sending-(?:recovery|text|groups|files|file-recovery))\.spec\.ts$/;
/**
 * Opt-in reference captures (compact-inbox-density-and-controls D11): they write screenshots for manual scoring and
 * run only in the `references` project, which exists only while BRIEF_REFERENCE_CAPTURE=1. No gate runs them.
 */
export const REFERENCE_SPEC = /(?:^|[\\/])[^\\/]*-references\.spec\.ts$/;
