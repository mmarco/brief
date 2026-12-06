/** Test-only: tool dependencies over an in-memory profile and a scripted retrieval worker. */
import type { Db } from '../../db/index';
import type { RagRequest, RagResult, RagStatus } from '../../shared/web/ragSearch';
import type { RetrievalApi, ToolDeps, ToolOutcome } from './types';
import { readRecordWhole } from './getRecord';

export const TEST_ZONE = 'America/New_York';
export const TEST_NOW = Date.parse('2026-09-22T14:00:00Z');

export function fakeRetrieval(
  answer: (request: RagRequest) => RagResult | Promise<RagResult>,
  status: Partial<RagStatus> = {},
): RetrievalApi & { requests: RagRequest[] } {
  const requests: RagRequest[] = [];
  return {
    requests,
    async query(request) {
      requests.push(request);
      return answer(request);
    },
    async status() {
      return { accounts: [], indexing: false, semantic: 'ready', ...status };
    },
  };
}

export function toolDeps(db: Db, retrieval?: RetrievalApi): ToolDeps {
  return { db, retrieval: () => retrieval, now: () => TEST_NOW, zone: TEST_ZONE, region: 'US' };
}

/** One record whole, as each entry of `get_record`'s result is read, in its own read transaction. */
export async function getRecord(deps: ToolDeps, args: { id: string }): Promise<ToolOutcome> {
  return deps.db.transaction(() => readRecordWhole(deps, args.id))();
}
