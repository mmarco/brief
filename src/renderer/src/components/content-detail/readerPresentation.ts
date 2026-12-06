import { createContext, useContext } from 'react';

/**
 * Where a live reader is drawn. `page` is the full Content route (Display
 * title, its own header line); `embedded` is a pane beside a list, such as
 * Inbox, whose source bar already names the source, account and date, so the
 * header sets only the facts and a Title-role subject (docs/DESIGN.md "Inbox
 * reader").
 */
export type ReaderPresentation = 'page' | 'embedded';
export const ReaderPresentationContext = createContext<ReaderPresentation>('page');
export const useReaderPresentation = (): ReaderPresentation => useContext(ReaderPresentationContext);
