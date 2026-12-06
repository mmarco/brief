/** Test-only helpers for the payload module tests (`payloads/*.test.ts`). Never imported by production. */
import { SourceContractError, type PayloadFields } from '../checks';

// A test draft is a deep copy edited freely before it is validated as unknown JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
export type Draft = Record<string, any>;
export type Edit = (draft: Draft) => void;

/** A deep copy of `payload` with `edit` applied. */
export function variant(payload: object, edit: Edit = () => undefined): PayloadFields {
  const draft = structuredClone(payload) as Draft;
  edit(draft);
  return draft;
}

/** The contract code `run` refuses with, or null when it accepts. Any other error propagates. */
export function refusal(run: () => void): string | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof SourceContractError) return error.code;
    throw error;
  }
}
