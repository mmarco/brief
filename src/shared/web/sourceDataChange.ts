/** A committed-source hint, never a payload; consumers re-read their active view. */
export interface SourceDataChange {
  accountId: string;
  sequence: number;
  /** Retention stopped the account importing or deleted its records: prepared copies holding it are dropped (D6). */
  removal?: true;
}
