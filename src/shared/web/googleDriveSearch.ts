/** Online Drive matches are provider metadata, separately labelled from local Search. */
/**
 * `ownerNames` are the owners other than the user, and `modifiedAt` the
 * provider's modified time, both from the metadata the search already
 * returned (search-ask-together): a merged Content row's second line.
 */
export interface DriveOnlineHit {
  accountId: string;
  fileId: string;
  recordId: string | null;
  title: string;
  mimeType: string;
  webViewLink: string;
  ownerNames: string[];
  modifiedAt: number | null;
}
export interface DriveOnlineSearchResult {
  status: 'ok' | 'partial' | 'unavailable' | 'not-connected';
  hits: DriveOnlineHit[];
}
