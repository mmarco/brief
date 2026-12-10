/**
 * The Google Drive seam (add-browser-session-sources D14): the reads that Drive acquisition makes, in Drive's own
 * terms. The browser client (`browser/client.ts`) implements it. The value types are the mapper's input types.
 */

export const DRIVE_FILE_FIELDS =
  'id,name,mimeType,description,owners(displayName,emailAddress),ownedByMe,parents,createdTime,modifiedTime,size,webViewLink,version,trashed,thumbnailLink';

export class GoogleDriveError extends Error {
  constructor(
    readonly code:
      | 'unavailable'
      | 'rate-limited'
      | 'permission-denied'
      | 'api-disabled'
      | 'invalid-response'
      | 'page-expired'
      | 'not-found'
      | 'too-large',
    readonly status: number | null = null,
  ) {
    super(`Google Drive ${code}`);
    this.name = 'GoogleDriveError';
  }
}
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  description?: string;
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
  /** Whether the account owns the file; absent for shared-drive files (complete-uat-ws05-search-drive D4). */
  ownedByMe?: boolean;
  parents?: string[];
  createdTime?: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  version?: string;
  trashed?: boolean;
  thumbnailLink?: string;
}
/**
 * 1 list entry of another form: its file id, or for an entry with no id a digest of its stable fields, the same at
 * each read of the entry (review S5).
 */
export type DriveListFault = string | { digest: string };

export interface DriveFilePage {
  files: DriveFile[];
  nextPageToken: string | null;
  incompleteSearch: boolean;
  /**
   * The file entries of another form on the page, each with its file id or the digest of an entry with no id
   * (make-source-imports-resilient 7.3). The connector sets each aside as 1 file.
   */
  bad?: DriveListFault[];
}
export interface DriveDrivePage {
  drives: Array<{ id: string; name: string }>;
  nextPageToken: string | null;
}
export interface DriveChangePage {
  changes: Array<{ fileId: string; removed: boolean; file?: DriveFile }>;
  nextPageToken: string | null;
  newStartPageToken: string | null;
  /**
   * The changes of another form on the page, each with its file id or the digest of a change with no file id
   * (make-source-imports-resilient 7.3). The connector sets each aside as 1 file.
   */
  bad?: DriveListFault[];
}
export interface DriveListFilesOptions {
  corpus: 'user' | 'drive';
  driveId?: string;
  pageToken?: string;
  q?: string;
  pageSize?: number;
}

/** The reads that Drive acquisition makes. */
export interface GoogleDriveSourceClient {
  listFiles(options: DriveListFilesOptions): Promise<DriveFilePage>;
  listDrives(pageToken?: string): Promise<DriveDrivePage>;
  startPageToken(driveId?: string): Promise<string>;
  listChanges(pageToken: string, driveId?: string): Promise<DriveChangePage>;
  getFile(fileId: string): Promise<DriveFile>;
}

/** A file's current text, bounded to `maxBytes`: an export for a Google Workspace file, a download for a stored one. */
export interface GoogleDriveTextReads {
  exportText(
    fileId: string,
    mimeType: 'text/plain' | 'text/csv',
    maxBytes: number,
  ): Promise<{ text: string; truncated: boolean }>;
  downloadText(fileId: string, maxBytes: number): Promise<{ text: string; truncated: boolean }>;
}

const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const fixedText = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new GoogleDriveError('invalid-response');
  return v;
};

/** A Drive file of the API's form, or `invalid-response`. */
export function parseDriveFile(value: unknown): DriveFile {
  if (!obj(value)) throw new GoogleDriveError('invalid-response');
  const id = fixedText(value.id),
    mimeType = fixedText(value.mimeType);
  // An empty name is a name: the mapper shows it as "Untitled file" (make-source-imports-resilient 7.2).
  if (typeof value.name !== 'string') throw new GoogleDriveError('invalid-response');
  const name = value.name;
  if (value.owners !== undefined && (!Array.isArray(value.owners) || value.owners.some((x) => !obj(x))))
    throw new GoogleDriveError('invalid-response');
  if (
    value.parents !== undefined &&
    (!Array.isArray(value.parents) || value.parents.some((x) => typeof x !== 'string'))
  )
    throw new GoogleDriveError('invalid-response');
  return {
    id,
    name,
    mimeType,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    ...(Array.isArray(value.owners)
      ? {
          owners: value.owners.map((x) => ({
            ...(typeof x.displayName === 'string' ? { displayName: x.displayName } : {}),
            ...(typeof x.emailAddress === 'string' ? { emailAddress: x.emailAddress } : {}),
          })),
        }
      : {}),
    ...(typeof value.ownedByMe === 'boolean' ? { ownedByMe: value.ownedByMe } : {}),
    ...(Array.isArray(value.parents) ? { parents: value.parents as string[] } : {}),
    ...(typeof value.createdTime === 'string' ? { createdTime: value.createdTime } : {}),
    ...(typeof value.modifiedTime === 'string' ? { modifiedTime: value.modifiedTime } : {}),
    ...(typeof value.size === 'string' ? { size: value.size } : {}),
    ...(typeof value.webViewLink === 'string' ? { webViewLink: value.webViewLink } : {}),
    ...(typeof value.version === 'string' ? { version: value.version } : {}),
    ...(typeof value.trashed === 'boolean' ? { trashed: value.trashed } : {}),
    ...(typeof value.thumbnailLink === 'string' ? { thumbnailLink: value.thumbnailLink } : {}),
  };
}
