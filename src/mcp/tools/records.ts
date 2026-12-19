/** How records are shaped for the model and frozen for Ask (one place for both). */
import type { RagHit } from '../../shared/web/ragSearch';
import type { ListedRecord } from '../../db/recordListing';
import type { SourceEntry } from '../../shared/web/types';
import { formatLocal } from './dates';
import { dateOfAllDayKey } from '../../shared/web/allDayDate';
import type { SentRecord, ToolRecord, ToolSourceStatus } from './types';
import { SOURCE_LIFECYCLE_LABELS, type RetrievalProvenance } from '../../shared/web/sourceLifecycle';
import type { AttachmentSummary } from '../../shared/web/sourceRetrieval';
import type { Db } from '../../db/index';
import { recordContacts } from '../../db/contacts/recordContacts';
import { teamsCitationOfRecord } from '../../db/teams/teamsAsk';

/** The citation token Ask's prompt asks the model to write. */
export const citeToken = (recordId: string): string => `{{cite:content:${recordId}}}`;

type Listable = Pick<
  RagHit,
  | 'recordId'
  | 'accountId'
  | 'source'
  | 'revision'
  | 'title'
  | 'timestamp'
  | 'allDay'
  | 'context'
  | 'bodyStatus'
  | 'snippet'
>;

/**
 * `threadKey`: the record's thread (src/db/threads.ts), sent as `threadId` when it has one; `replyThreadKey`: its
 * Slack reply chain, sent as `replyThreadId` when it has one (add-ask-attention-filters).
 */
export function toolRecord(
  hit: Omit<Listable, 'snippet'> &
    Partial<RetrievalProvenance> & {
      threadKey?: string | null | undefined;
      replyThreadKey?: string | null | undefined;
    },
  accountLabel: string | null,
  zone: string,
): ToolRecord {
  // An all-day occurrence's timestamp is its date key: print the date, never a time in the Mac's zone.
  const date =
    hit.timestamp === null ? null : hit.allDay ? dateOfAllDayKey(hit.timestamp) : formatLocal(hit.timestamp, zone);
  return {
    id: hit.recordId,
    cite: citeToken(hit.recordId),
    source: hit.source,
    account: accountLabel,
    title: hit.title,
    date,
    ...(hit.allDay ? { allDay: true as const } : {}),
    context: hit.context,
    bodyStatus: hit.bodyStatus,
    ...(hit.threadKey ? { threadId: hit.threadKey } : {}),
    ...(hit.replyThreadKey ? { replyThreadId: hit.replyThreadKey } : {}),
    ...provenanceFields(hit, zone),
  };
}

/**
 * What every record tool tells the model about a record's lifecycle (retain-deleted-source-records): nothing for a
 * current record; for a record retained after its source proved it deleted, the label Deleted at source, the source's
 * reason and times, and the acquired version its text is. One shape for search, list_records and get_record.
 */
export function provenanceFields(
  provenance: Partial<RetrievalProvenance>,
  zone: string,
): { sourceStatus?: ToolSourceStatus; version?: RetrievalProvenance['version'] } {
  const status = provenance.sourceStatus;
  if (!status || status.state === 'current') return {};
  return {
    sourceStatus: {
      state: status.state,
      label: SOURCE_LIFECYCLE_LABELS[status.state],
      reason: status.reason,
      sourceDeletedAt: status.sourceDeletedAt === null ? null : formatLocal(status.sourceDeletedAt, zone),
      observedAt: status.observedAt === null ? null : formatLocal(status.observedAt, zone),
    },
    version: provenance.version ?? null,
  };
}

/** A search or listing hit as sent: only its snippet reached the model. */
export function snippetSent(
  hit: (Listable & { kind?: RagHit['kind'] }) | ListedRecord,
  attachmentSummary?: AttachmentSummary,
  slackProfile = false,
): SentRecord {
  const profile = hit.source === 'slack' && (slackProfile || ('kind' in hit && hit.kind === 'card'));
  const entry: SourceEntry = {
    contentId: hit.recordId,
    source: hit.source,
    reference: { kind: 'source', source: hit.source, accountId: hit.accountId, recordId: hit.recordId },
    sentRevision: hit.revision,
    context: hit.context,
    timestamp: hit.timestamp,
    ...(hit.allDay ? { allDay: true as const } : {}),
    title: hit.title,
    threadId: null,
    bodyStatus: hit.bodyStatus,
    deepLink: null,
    participants: [],
    metadataLines: profile ? [`Slack profile: ${hit.title || 'no name'}`] : [],
    topics: [],
    ...(attachmentSummary ? { attachmentSummary } : {}),
    bodyMd: hit.snippet,
  };
  // The retained version the snippet was read from (retain-deleted-source-records), when the hit carries provenance.
  const version = 'version' in hit ? hit.version : undefined;
  return { entry, sentAs: 'snippet', ...(version === undefined ? {} : { version }) };
}

/**
 * A record as Ask receives it: a Teams record under its Teams citation, every other record unchanged
 * (unify-teams-shared-surfaces 7.2). The Teams citation (teams_citations) is the one form that saved answers hold and
 * the Ask thread opens, and it is fenced by the Teams revision. Null: a Teams record that Ask cannot cite.
 */
export function askCited<T extends { id: string }>(
  db: Db,
  sent: SentRecord,
  data: T,
): { sent: SentRecord; data: T } | null {
  if (sent.entry.source !== 'teams') return { sent, data };
  const citation = teamsCitationOfRecord(db, sent.entry.contentId);
  if (!citation) return null;
  const entry: SourceEntry = {
    ...sent.entry,
    contentId: citation.id,
    ...(sent.entry.reference ? { reference: { ...sent.entry.reference, recordId: citation.id } } : {}),
    sentRevision: Math.max(1, citation.revision),
  };
  return {
    sent: { ...sent, entry },
    data: { ...data, id: citation.id, ...('cite' in data ? { cite: citeToken(citation.id) } : {}) },
  };
}

/**
 * A record's parties as Ask's tools report them (add-contact-management): one
 * whose address or number several Contacts hold is reported as shared, with
 * its label and every holder, and is never credited to one of them; one whose
 * Contact is verified (a card, or the name the user gave it) carries that
 * Contact.
 */
export interface ToolParty {
  role: string;
  value: string;
  contact?: { contactId: string; name: string };
  shared?: { label: string | null; holders: Array<{ contactId: string; name: string }> };
}
export function toolPartiesOf(db: Db, recordIds: readonly string[]): Map<string, ToolParty[]> {
  const out = new Map<string, ToolParty[]>();
  for (const [id, contacts] of recordContacts(db, recordIds)) {
    out.set(
      id,
      contacts.parties
        .filter((p) => !p.self && !p.resource)
        .map((p): ToolParty => ({
          role: p.role,
          value: p.value,
          ...(p.shared
            ? {
                shared: {
                  label: p.shared.label,
                  holders: p.shared.holders.map((h) => ({ contactId: h.id, name: h.name })),
                },
              }
            : {}),
          ...(!p.shared && p.contact?.verified && p.contact.name
            ? { contact: { contactId: p.contact.id, name: p.contact.name } }
            : {}),
        })),
    );
  }
  return out;
}
/** The shared parties of each record, for search and list_records rows that carry no participant list. */
export function sharedPartiesOf(db: Db, recordIds: readonly string[]): Map<string, ToolParty[]> {
  const out = new Map<string, ToolParty[]>();
  for (const [id, parties] of toolPartiesOf(db, recordIds)) {
    const shared = parties.filter((p) => p.shared);
    if (shared.length) out.set(id, shared);
  }
  return out;
}
