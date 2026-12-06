/** Renderer shape; kept independent of connector modules in the web TS project. */
export type GoogleCardJson = null | boolean | number | string | GoogleCardJson[] | { [key: string]: GoogleCardJson };
export type GoogleCardFields = Record<string, Array<Record<string, GoogleCardJson>> | undefined>;
export interface GoogleCardAccount {
  accountId: string;
  accountLabel: string;
  count: number;
  enabled: boolean;
  importStatus: 'active' | 'completed' | 'abandoned' | 'idle';
  lastSuccessAt: number | null;
  removalCoverage: 'verified' | 'unverified';
  lastError: string | null;
}
export interface GoogleSourceCardSummary {
  id: string;
  accountId: string;
  displayName: string;
  nativeKey: string;
  modifiedAt: number | null;
}
export interface GoogleSourceCardPage {
  items: GoogleSourceCardSummary[];
  nextCursor: string | null;
}
export interface GoogleSourceCardDetail extends GoogleSourceCardSummary {
  card: {
    source: 'google-contacts';
    identifiers: Array<{ kind: 'email' | 'phone'; label: string | null; value: string; normalizedValue: string }>;
    fields: GoogleCardFields;
    metadata: Record<string, GoogleCardJson>;
  };
}
