import type { KnowledgeListRequest, KnowledgePage } from '../../shared/web/knowledge';
import type { SourceStatusFacts, WhatsappHistory } from '../../shared/web/sourceStatusMetadata';
import type { SourceSyncSnapshot } from '../../shared/web/sourceSyncStatus';
import type { RagRequest, RagResult, RagSourceCounts, RagStatus } from '../../shared/web/ragSearch';
export type RetrievalRequest =
  | { id: number; type: 'query'; request: RagRequest }
  | { id: number; type: 'knowledge-query'; generation: string; request: KnowledgeListRequest }
  | { id: number; type: 'counts'; query: string; contactId?: string }
  | { id: number; type: 'status' | 'rebuild' }
  | { id: number; type: 'source-facts' | 'sync-status' | 'whatsapp-history' }
  | { id: number; type: 'cancel'; requestId: number }
  /** Main's current embedding runtime (self-contained-mac-install D4); null while none is running. No reply. */
  | { id: number; type: 'embedding-origin'; origin: string | null };
export type RetrievalReply =
  | {
      id: number;
      type: 'result';
      value:
        | RagResult
        | RagSourceCounts
        | RagStatus
        | SourceStatusFacts
        | SourceSyncSnapshot[]
        | WhatsappHistory
        | KnowledgePage;
    }
  | { id: number; type: 'error'; code: string };
