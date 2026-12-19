/** Microsoft accounts and their sources (add-microsoft-outlook-mail): renderer-safe names and copy. */
export const MICROSOFT_SOURCES = ['outlook-mail', 'teams'] as const;
export type MicrosoftSource = (typeof MICROSOFT_SOURCES)[number];
export type MicrosoftAccountType = 'personal' | 'work';
