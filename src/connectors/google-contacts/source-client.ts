/**
 * The Google Contacts seam (add-browser-session-sources D14): the People reads that acquisition makes, in the People
 * API's own terms. The browser client (`browser/client.ts`) implements it. The value types are the mapper's input types.
 */
import { GOOGLE_CONTACT_FIELDS } from '../../source/contract';
import type { GoogleContactGroupsPage, GoogleContactGroupsRequest } from './groups-client';

export const PEOPLE_FIELDS = GOOGLE_CONTACT_FIELDS.join(',');
export const PEOPLE_PAGE_SIZE = 100;
/** The largest prepared page envelope the connector commits. */
export const PEOPLE_PREPARED_LIMIT = 32 * 1024 * 1024;

export interface PeoplePage {
  connections: unknown[];
  nextPageToken: string | null;
  nextSyncToken: string | null;
  /**
   * The person entries of another form on the page, each with its key (`people/<id>`) or null when it has no usable id
   * (make-source-imports-resilient 6.2). The connector sets each aside as 1 contact.
   */
  bad?: Array<string | null>;
}
export interface PeopleRequest {
  syncToken?: string;
  pageToken?: string;
  pageSize?: number;
}

/** The reads that Google Contacts acquisition makes. */
export interface GoogleContactsSourceClient {
  listConnections(request?: PeopleRequest): Promise<PeoplePage>;
  readContactGroupsPage(request?: GoogleContactGroupsRequest): Promise<GoogleContactGroupsPage>;
}
