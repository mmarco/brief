import { createContext, type MutableRefObject } from 'react';

/** `focus`: only a message Reply focuses the field; a reply summary or the Thread's Back leaves focus alone. */
export type SwitchInboxComposer = (parent: string | null, after: () => void, focus: boolean) => void;
export type OpenInboxThread = (parent: string, recordId: string, focus: boolean) => void;

/** The portal keeps the source-owned editor mounted if its virtual message row leaves the viewport. */
export const InboxReplyLayout = createContext<{
  mailHost: HTMLDivElement;
  recordId: string;
  switchComposer: MutableRefObject<SwitchInboxComposer | null>;
  openThread: MutableRefObject<OpenInboxThread | null>;
} | null>(null);
