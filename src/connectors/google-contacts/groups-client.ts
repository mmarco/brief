import { GoogleContactsError } from './errors';

export const GOOGLE_CONTACT_GROUPS_URL = 'https://people.googleapis.com/v1/contactGroups';
export const GOOGLE_CONTACT_GROUPS_PAGE_SIZE = 500;
const GROUP_FIELDS = 'groupType,name,metadata,memberCount';

export interface GoogleContactGroupsRequest {
  pageToken?: string;
  signal?: AbortSignal;
}

export interface GoogleContactGroup {
  resourceName: string;
  name: string | null;
  groupType: 'USER_CONTACT_GROUP' | 'SYSTEM_CONTACT_GROUP' | 'GROUP_TYPE_UNSPECIFIED' | null;
  memberCount: number | null;
  metadata: {
    deleted: boolean;
    updateTime: string | null;
  };
}

export interface GoogleContactGroupsPage {
  contactGroups: GoogleContactGroup[];
  nextPageToken: string | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never {
  throw new GoogleContactsError('google-contacts-invalid-response');
}

export function contactGroupsUrl(request: GoogleContactGroupsRequest): string {
  if (request.pageToken !== undefined && (typeof request.pageToken !== 'string' || !request.pageToken)) invalid();
  const url = new URL(GOOGLE_CONTACT_GROUPS_URL);
  url.searchParams.set('pageSize', String(GOOGLE_CONTACT_GROUPS_PAGE_SIZE));
  url.searchParams.set('groupFields', GROUP_FIELDS);
  if (request.pageToken) url.searchParams.set('pageToken', request.pageToken);
  return url.toString();
}

export function parseContactGroupsPage(body: unknown): GoogleContactGroupsPage {
  if (!record(body)) invalid();
  const rawGroups = body.contactGroups;
  if ('error' in body) invalid();
  if (rawGroups === undefined) {
    for (const [key, value] of Object.entries(body)) {
      if (key === 'totalItems' && value === 0) continue;
      if (key === 'nextPageToken' && typeof value === 'string' && value) continue;
      if (key === 'nextSyncToken' && typeof value === 'string' && value) continue;
      invalid();
    }
  }
  if (rawGroups !== undefined && !Array.isArray(rawGroups)) invalid();
  const groups: unknown[] = Array.isArray(rawGroups) ? rawGroups : [];
  if (groups.length > GOOGLE_CONTACT_GROUPS_PAGE_SIZE) invalid();
  if (body.nextPageToken !== undefined && (typeof body.nextPageToken !== 'string' || !body.nextPageToken)) invalid();

  const seen = new Set<string>();
  const contactGroups = groups.map((value): GoogleContactGroup => {
    if (!record(value)) invalid();
    const resourceName = value.resourceName;
    if (typeof resourceName !== 'string' || !/^contactGroups\/[^/]+$/.test(resourceName) || seen.has(resourceName))
      invalid();
    seen.add(resourceName);

    const rawMetadata = value.metadata;
    if (rawMetadata !== undefined && !record(rawMetadata)) invalid();
    const metadata = record(rawMetadata) ? rawMetadata : {};
    if (metadata.deleted !== undefined && typeof metadata.deleted !== 'boolean') invalid();
    if (metadata.updateTime !== undefined && (typeof metadata.updateTime !== 'string' || !metadata.updateTime))
      invalid();
    const deleted = metadata.deleted === true;
    const rawMemberCount = value.memberCount;
    if (
      rawMemberCount !== undefined &&
      (typeof rawMemberCount !== 'number' || !Number.isSafeInteger(rawMemberCount) || rawMemberCount < 0)
    )
      invalid();

    const name = value.name;
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) invalid();
    if (!deleted && typeof name !== 'string') invalid();
    const rawGroupType = value.groupType;
    let groupType: GoogleContactGroup['groupType'];
    switch (rawGroupType) {
      case 'USER_CONTACT_GROUP':
      case 'SYSTEM_CONTACT_GROUP':
      case 'GROUP_TYPE_UNSPECIFIED':
        groupType = rawGroupType;
        break;
      case undefined:
        if (!deleted) invalid();
        groupType = null;
        break;
      default:
        invalid();
    }
    return {
      resourceName,
      name: typeof name === 'string' ? name : null,
      groupType,
      memberCount: typeof rawMemberCount === 'number' ? rawMemberCount : null,
      metadata: {
        deleted,
        updateTime: typeof metadata.updateTime === 'string' ? metadata.updateTime : null,
      },
    };
  });

  return {
    contactGroups,
    nextPageToken: (body.nextPageToken as string | undefined) ?? null,
  };
}
