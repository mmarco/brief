/** Stored identities only; source text and URLs never authorize a native launch. */
export type ImessageHandoffAction =
  | { kind: 'reply'; recordId: string }
  | { kind: 'new-group'; draftId: string; revision: number }
  | { kind: 'batch'; accountId: string; batchId: string };

export interface ImessageHandoffResult {
  state: 'opened-app';
  instruction: string;
}
