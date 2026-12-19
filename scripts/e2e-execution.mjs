/** Shared by Playwright configs, branch selection and the plain Node runners. */
export const REAL_SPEC = /(?:^|[\\/])(?:qa-real-|manuscript-|sqlite-consumer-real-)[^\\/]*\.spec\.ts$/;
export const ISOLATED_DELIVERY_SPEC =
  /(?:^|[\\/])(?:slack-send-crash|slack-send|whatsapp-sending-(?:recovery|text|groups|files|file-recovery))\.spec\.ts$/;
/**
 * Opt-in reference captures (compact-inbox-density-and-controls D11): they write screenshots for manual scoring and
 * run only in the `references` project, which exists only while BRIEF_REFERENCE_CAPTURE=1. No gate runs them.
 */
export const REFERENCE_SPEC = /(?:^|[\\/])[^\\/]*-references\.spec\.ts$/;
/**
 * Opt-in personal and live specs (add-personal-test-profiles D10, D11): they run only in the `personal` project
 * (BRIEF_PERSONAL_TESTS=1) and the `live` project (BRIEF_LIVE_TESTS=1). No gate runs them.
 */
export const PERSONAL_SPEC = /(?:^|[\\/])personal-[^\\/]*\.spec\.ts$/;
export const LIVE_SPEC = /(?:^|[\\/])live-[^\\/]*\.spec\.ts$/;
