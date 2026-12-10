/**
 * The Drive calls that main makes outside acquisition (add-browser-session-sources D14, D15): online search, the
 * preview, the file read for Ask, hit resolution and the account access check. The browser client
 * (`browser/liveClient.ts`) implements it. Main names it in `src/main/google/googleDriveLiveClient.ts`.
 */
import type { GoogleDriveSourceClient, GoogleDriveTextReads } from './source-client';

/** An image that main sends to the renderer as bytes; its provider URL never leaves main. */
export interface DriveImage {
  bytes: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
}

/** Exactly the Drive calls of googleDriveOnlineSearch, googleDrivePreview, googleDriveReadFile and googleDriveResolveHit. */
export interface GoogleDriveLiveClient
  extends Pick<GoogleDriveSourceClient, 'listFiles' | 'listDrives' | 'getFile'>, GoogleDriveTextReads {
  thumbnail(fileId: string): Promise<DriveImage | null>;
  firstSlideImage(fileId: string): Promise<DriveImage | null>;
  firstSheetCells(fileId: string): Promise<{ tab: string; rows: string[][] } | null>;
}
