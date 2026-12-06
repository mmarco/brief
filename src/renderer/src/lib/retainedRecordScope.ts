import { createContext } from 'react';

/**
 * True only inside the retained-record detail owner: the Content page's reader of one record
 * (retain-deleted-source-records). Its media requests declare it, so main may show the held copies of a record
 * retained Deleted at source there. Inbox, chat histories, Ask's thread panes and every other reader read current
 * records only, and main refuses them a retained record's media.
 */
export const RetainedRecordScope = createContext(false);
