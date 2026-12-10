/** Provider file metadata to Brief's deliberately bodyless source payload. */
import type { SourcePayloads } from '../../source/contract';
import type { DriveFile } from './source-client';
import { safeGoogleFileUrl } from '../../source/googleDriveUrl';
export { safeGoogleFileUrl } from '../../source/googleDriveUrl';

const text = (value: string | undefined, limit: number): string =>
  (value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, limit);
const date = (value: string | undefined): number | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};
export function mapDriveFile(file: DriveFile, parentNames: readonly string[] = []): SourcePayloads['google-drive'] {
  const name = text(file.name, 512) || 'Untitled file';
  const description = file.description === undefined ? null : text(file.description, 4096);
  const owners = (file.owners ?? []).slice(0, 20);
  const parentIds = (file.parents ?? []).slice(0, 20).map((x) => text(x, 256));
  const modifiedAt = date(file.modifiedTime),
    createdAt = date(file.createdTime);
  const size = file.size === undefined ? null : Number(file.size);
  return {
    source: 'google-drive',
    nativeKey: file.id,
    fileId: file.id,
    context: 'ambiguous',
    title: name,
    timestamp: modifiedAt ?? createdAt,
    body: '',
    bodyFormat: 'text',
    bodyStatus: 'not-downloaded',
    ...(description ? { preview: description.slice(0, 300) } : {}),
    ...(file.version ? { providerRevision: text(file.version, 64) } : {}),
    mimeType: text(file.mimeType, 256),
    description,
    ownerNames: owners.map((x) => text(x.displayName, 256)).filter(Boolean),
    ownerEmails: owners.map((x) => text(x.emailAddress, 320)).filter(Boolean),
    ...(typeof file.ownedByMe === 'boolean' ? { ownedByMe: file.ownedByMe } : {}),
    parentIds,
    parentNames: parentNames.slice(0, 20).map((x) => text(x, 512)),
    createdAt,
    modifiedAt,
    size: size !== null && Number.isSafeInteger(size) && size >= 0 ? size : null,
    webViewLink: safeGoogleFileUrl(file.webViewLink, file.id),
  };
}
