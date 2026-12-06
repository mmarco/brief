/** What a keyword-only search answer says (basic-rag-search), for Search and Ask's review. */
import type { RagWarning } from '../../../shared/web/ragSearch.js';

export const KEYWORD_ONLY_COPY = 'Keyword search only';
const REASONS: Record<RagWarning, string> = {
  'model-disabled': 'semantic search is off in Settings',
  'model-unavailable': 'the local embedding model is not ready',
  'embedding-failed': 'the local embedding model did not answer',
  'sqlite-vec-unavailable': 'vector search could not load',
};
export function keywordOnlyCopy(warning: RagWarning): string {
  return `${KEYWORD_ONLY_COPY}: ${REASONS[warning]}.`;
}
