/**
 * Drive calls outside acquisition on the browser path (add-browser-session-sources D1, D15, task 6.5). Each call runs
 * in the account's page while main holds the account's page lease, so it waits while a visible sign-in holds every
 * lease and never runs beside the account's import. A lost session or a changed web app moves the account's browser
 * state (D7) through `GoogleBrowserPort.runFailed`, and the call rejects with no partial answer.
 */
import { createGoogleDriveBrowserLiveClient } from '../../connectors/google-drive/browser/liveClient';
import { accountPacer } from '../../shared/node/browser-session/pacing';
import type { GoogleBrowserPort } from '../sources/google/browserGmail';
import type { GoogleDriveLiveClient } from './googleDriveLiveClient';

type Method = keyof GoogleDriveLiveClient;

export function googleDriveBrowserLiveClient(
  port: GoogleBrowserPort,
  accountKey: string,
  signal: AbortSignal,
): GoogleDriveLiveClient {
  const key = accountKey.trim().toLowerCase();
  const run = async <M extends Method>(
    method: M,
    args: Parameters<GoogleDriveLiveClient[M]>,
  ): Promise<Awaited<ReturnType<GoogleDriveLiveClient[M]>>> => {
    if (port.state(key) !== 'connected') throw new Error('drive-unavailable');
    try {
      return await port.withAccountPage(
        key,
        (page, origins) => {
          const client = createGoogleDriveBrowserLiveClient(page, {
            origins,
            pacer: accountPacer(port, 'google', key),
            signal,
            account: key,
          });
          const call = client[method] as (
            ...a: Parameters<GoogleDriveLiveClient[M]>
          ) => ReturnType<GoogleDriveLiveClient[M]>;
          return call(...args) as Promise<Awaited<ReturnType<GoogleDriveLiveClient[M]>>>;
        },
        signal,
        'google-drive.read',
      );
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === 'BrowserSignInNeededError' || error.name === 'BrowserNeedsUpdateError')
      )
        port.runFailed?.(key, error);
      // No page for the account: its session is not usable, or Chrome is not available.
      if (
        error instanceof Error &&
        (error.name === 'AccountNotUsableError' ||
          error.name === 'BrowserLeaseDeniedError' ||
          error.name === 'ChromeUnavailableError')
      )
        throw new Error('drive-unavailable');
      throw error;
    }
  };
  return {
    listFiles: (...args) => run('listFiles', args),
    listDrives: (...args) => run('listDrives', args),
    getFile: (...args) => run('getFile', args),
    exportText: (...args) => run('exportText', args),
    downloadText: (...args) => run('downloadText', args),
    thumbnail: (...args) => run('thumbnail', args),
    firstSlideImage: (...args) => run('firstSlideImage', args),
    firstSheetCells: (...args) => run('firstSheetCells', args),
  };
}
