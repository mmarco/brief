/**
 * The browser implementation of `GoogleDriveLiveClient` (add-browser-session-sources D15, task 6.5): main's Drive
 * calls outside acquisition, in the account's page, through the same Drive web app operations as acquisition
 * (`client.ts`). Each answer has the REST client's shape, so online search, the preview, the file read for Ask and hit
 * resolution do not change.
 *
 * - Doc export and the text file read for Ask are browser downloads in the account's page (`client.ts`): the bytes
 *   stay in memory up to the read's bound, Chrome writes no file, and the page keeps the Drive app.
 * - The thumbnail is read in the page and returned as bytes in memory. The preview owner keeps them only in its
 *   short-lived grant; nothing is written to disk or stored as a record.
 * - The first-slide image and the first-tab cells have no recorded web-app call yet (task 15.x). They answer null, so
 *   the preview shows the file's thumbnail, as the REST path does when those reads fail.
 * - A lost session throws `BrowserSignInNeededError` before any partial answer; the caller drops the account's
 *   results.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import { GoogleDriveError } from '../source-client';
import type { GoogleDriveLiveClient } from '../live-client';
import { createGoogleDriveBrowserClient, type GoogleDriveBrowserClientOptions } from './client';

/** The largest thumbnail the preview accepts, as on the REST path. */
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function createGoogleDriveBrowserLiveClient(
  page: Page,
  o: GoogleDriveBrowserClientOptions,
): GoogleDriveLiveClient {
  const drive = createGoogleDriveBrowserClient(page, o);
  return {
    listFiles: (options) => drive.listFiles(options),
    listDrives: (pageToken) => drive.listDrives(pageToken),
    getFile: (fileId) => drive.getFile(fileId),
    exportText: (fileId, mimeType, maxBytes) => drive.exportText(fileId, mimeType, maxBytes),
    downloadText: (fileId, maxBytes) => drive.downloadText(fileId, maxBytes),
    async thumbnail(fileId) {
      const answer = await drive.thumbnailBytes(fileId);
      if (!answer) return null;
      const mimeType = answer.type.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!IMAGE_TYPES.has(mimeType)) return null;
      if (answer.bytes.length > THUMBNAIL_MAX_BYTES) throw new GoogleDriveError('too-large');
      return { bytes: new Uint8Array(answer.bytes), mimeType: mimeType as 'image/png' | 'image/jpeg' | 'image/webp' };
    },
    firstSlideImage: async () => null,
    firstSheetCells: async () => null,
  };
}
