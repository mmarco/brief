import { createContext } from 'react';

/** A host may defer Slack and WhatsApp file acquisition until an exact file is selected. */
export const AttachmentAutoFetchContext = createContext(true);
