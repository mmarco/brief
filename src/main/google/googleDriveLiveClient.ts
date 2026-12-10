/**
 * The Drive calls that main makes outside acquisition (add-browser-session-sources D14, D15): online search, the
 * preview, the file read for Ask, hit resolution and the account access check. The browser client
 * (`googleDriveBrowserLiveClient`, through `driveClientForAccount`) satisfies it.
 */
import type { GoogleDriveLiveClient } from '../../connectors/google-drive/live-client';

export type { GoogleDriveLiveClient };

/** Builds the live client of one Google account. It throws `drive-unavailable` for an account that cannot read. */
export type GoogleDriveLiveClientFactory = (accountKey: string, signal: AbortSignal) => GoogleDriveLiveClient;
