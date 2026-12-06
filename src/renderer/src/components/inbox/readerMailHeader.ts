import { createContext } from 'react';

/** The shared frame hosts the selected email's existing action owner. */
export const ReaderMailActionsContext = createContext<HTMLElement | null>(null);

/** The shared frame hosts the mail thread's history disclosure between the subject and the envelope (D9). */
export const ReaderMailHistoryContext = createContext<HTMLElement | null>(null);

/**
 * The shared frame's place for the open record's "Open in …" link, at the end of its first line
 * (unify-inbox-reader-headers D1). A detail outside a frame has none and keeps its own button below the body.
 */
export const ReaderSourceLinkContext = createContext<HTMLElement | null>(null);

/**
 * Whether this detail may fill the frame's link slot. A mail thread reader gives it to the selected message only; an
 * expanded other message keeps its own button (inbox-conversations "Expanded message of a thread").
 */
export const ReaderSourceLinkOwnerContext = createContext(true);

/**
 * Whether the selected mail message's star takes the S shortcut in this frame. Only the Inbox reader says yes: other
 * hosts (the Assistant thread pane, the Contact email pane, Knowledge) can be mounted beside it or hidden, and S must
 * never star a message in a pane the user is not reading (unify-inbox-reader-headers D3).
 */
export const ReaderStarShortcutContext = createContext(false);
