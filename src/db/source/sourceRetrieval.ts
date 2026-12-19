/** Allowlisted, local sanitized retrieval boundary. Raw payloads stop here. */
import { accountInMode } from '../accountMode';
import type { Db } from '../index';
import type { SourcePayload, JsonValue } from '../../source/contract';
import { requireSource } from '../../source/contract';
import { HIDDEN_PHASES_SQL } from './sourceAccounts';
import { retainedDeletedSql, type EligibilityPurpose, type SourceRecord } from './sourceRecords';
import type { SourceRepository, StoredSource } from './sourceRepository';
import type {
  RetrievalRead,
  RetrievalMetadata,
  RetrievalIdentifier,
  RetrievalTime,
} from '../../shared/web/sourceRetrieval';
import { trimLinks } from '../../shared/node/linkTrim';
import {
  CURRENT_SOURCE_STATUS,
  type RetrievalProvenance,
  type SourceLifecycleStatus,
  type SourceVersionRef,
} from '../../shared/web/sourceLifecycle';
import { getSourceLifecycle } from './sourceLifecycle';
import { getCurrentSourceVersion, readSourceVersion } from './sourceVersions';
import { stmt } from '../statements';
import { cleanText } from './inspectionHelpers';
import { gmailRepository } from '../gmail/gmail';
import { appleMailRepository } from '../apple/appleMail';
import { imessageRepository } from '../imessage/imessage';
import { appleNotesRepository } from '../apple/appleNotes';
import { appleCalendarRepository } from '../apple/appleCalendar';
import { googleCalendarRepository } from '../google/googleCalendar';
import { appleContactsRepository } from '../apple/appleContactsRepository';
import { googleContactsRepository } from '../google/googleContactsRepository';
import { googleDriveRepository } from '../google/googleDriveRepository';
import { whatsappRepository } from '../whatsapp/whatsapp';
import { obsidianRepository, obsidianVaultName } from '../obsidian/obsidian';
import { slackRepository } from '../slack/slack';
import { outlookMailRepository } from '../outlook-mail/outlookMail';
import { teamsMessageParties, teamsRepository } from '../teams/teamsRepository';

export const RETRIEVAL_REPOSITORIES = {
  gmail: gmailRepository,
  'apple-mail': appleMailRepository,
  imessage: imessageRepository,
  'apple-notes': appleNotesRepository,
  'apple-calendar': appleCalendarRepository,
  'google-calendar': googleCalendarRepository,
  'apple-contacts': appleContactsRepository,
  'google-contacts': googleContactsRepository,
  'google-drive': googleDriveRepository,
  whatsapp: whatsappRepository,
  obsidian: obsidianRepository,
  slack: slackRepository,
  'outlook-mail': outlookMailRepository,
  teams: teamsRepository,
} satisfies Record<SourcePayload['source'], SourceRepository>;

/** Historical migration fixtures run current Contact projection before schema 041.
 * Only a stamped WhatsApp schema is cached: an upgrade on the same connection
 * must gain its deletion guard, and a stamped but broken schema must still fail.
 */
const whatsappSchemas = new WeakSet<Db>();
function hasWhatsappSchema(db: Db): boolean {
  if (whatsappSchemas.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=41').get()) return false;
  whatsappSchemas.add(db);
  return true;
}
/** The same guard for Obsidian (schema 049). */
const obsidianSchemas = new WeakSet<Db>();
function hasObsidianSchema(db: Db): boolean {
  if (obsidianSchemas.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=49').get()) return false;
  obsidianSchemas.add(db);
  return true;
}
/** The same guard for Outlook Mail (schema 072). */
const outlookMailSchemas = new WeakSet<Db>();
function hasOutlookMailSchema(db: Db): boolean {
  if (outlookMailSchemas.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=72').get()) return false;
  outlookMailSchemas.add(db);
  return true;
}

export type { EligibilityPurpose };

/** The same guard for Teams on the shared source model (schema 127). */
const teamsSchemas = new WeakSet<Db>();
function hasTeamsSchema(db: Db): boolean {
  if (teamsSchemas.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=127').get()) return false;
  teamsSchemas.add(db);
  return true;
}

/** Migration fixtures held below 079 have no lifecycle table: nothing is retained there. */
const lifecycleSchemas = new WeakSet<Db>();
function hasLifecycleSchema(db: Db): boolean {
  if (lifecycleSchemas.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=79').get()) return false;
  lifecycleSchemas.add(db);
  return true;
}

/**
 * The one eligibility rule for search candidates, the Ask tools, saved-copy status and every Contact and card
 * reader, for an explicit `purpose` (see EligibilityPurpose). Runtime readers use the current schema. The optional
 * connection supports historical Contact projection fixtures before WhatsApp existed.
 */
export function sourceEligibleSql(record: string, connection: string, purpose: EligibilityPurpose, db?: Db): string {
  const provider =
    !db || hasWhatsappSchema(db)
      ? ` AND NOT (${record}.kind='whatsapp' AND EXISTS(SELECT 1 FROM whatsapp_messages wm WHERE wm.record_id=${record}.id AND wm.deleted_at IS NOT NULL))`
      : '';
  // An Obsidian note removed from its vault or excluded in Obsidian (D98, D102): readable in Content, never live for Search or Ask.
  const removedNote =
    !db || hasObsidianSchema(db)
      ? ` AND NOT (${record}.kind='obsidian' AND EXISTS(SELECT 1 FROM obsidian_notes onr WHERE onr.record_id=${record}.id AND onr.removed_at IS NOT NULL))`
      : '';
  // An Outlook message in a folder Brief does not hold (D142): kept, never live for Search or Ask.
  const outlookHeld =
    !db || hasOutlookMailSchema(db)
      ? ` AND NOT (${record}.kind='outlook-mail' AND EXISTS(SELECT 1 FROM outlook_mail_messages om WHERE om.record_id=${record}.id AND om.held=0))`
      : '';
  // A Teams message in a conversation the account no longer reaches (access lost, unify-teams-shared-surfaces): kept,
  // never live for Search or Ask until a verified page restores the conversation.
  const teamsReachable =
    !db || hasTeamsSchema(db)
      ? ` AND NOT (${record}.kind='teams' AND EXISTS(SELECT 1 FROM teams_messages tmr JOIN teams_conversations tcr
   ON tcr.account_id=tmr.account_id AND tcr.conversation=tmr.conversation WHERE tmr.record_id=${record}.id AND tcr.accessible=0))`
      : '';
  const account = `${connection}.phase NOT IN ${HIDDEN_PHASES_SQL}
 AND NOT (${record}.kind='apple-contacts' AND EXISTS(SELECT 1 FROM apple_contacts_account_state ac WHERE ac.account_id=${record}.account_id AND ac.cleanup_phase<>'idle'))`;
  const current = `${record}.state='live'${provider}${removedNote}${outlookHeld}${teamsReachable}`;
  if (purpose === 'active' || (db && !hasLifecycleSchema(db))) return `${current} AND ${account}`;
  // A WhatsApp tombstone and a missing Obsidian note keep a live registry row (their marks are typed); every other
  // verified deletion tombstones the registry. Either way the lifecycle says Deleted at source, and only then.
  // A purged record's lifecycle is Deleted from Brief, never Deleted at source, and its acceptance hides it at once.
  const purged = `EXISTS(SELECT 1 FROM source_record_lifecycle sp WHERE sp.record_id=${record}.id AND sp.state='deleted-from-brief')`;
  return `((${current} AND NOT ${purged}) OR ${retainedDeletedSql(`${record}.id`)}) AND ${account}`;
}

const clean = cleanText;
const nullable = (s: string | null): string | null => (s === null ? null : clean(s));
const scope = (r: SourceRecord, ...keys: string[]): string => JSON.stringify([r.kind, r.account_id, ...keys]);
const time = (t: RetrievalTime): RetrievalTime => ({
  instant: t.instant,
  date: nullable(t.date),
  timeZone: nullable(t.timeZone),
});
// Only explicitly selected provider fields become searchable, never provenance blobs.
const googleFields = [
  'displayName',
  'givenName',
  'middleName',
  'familyName',
  'value',
  'name',
  'title',
  'department',
  'formattedValue',
  'streetAddress',
  'city',
  'region',
  'postalCode',
  'country',
] as const;
/** A property value as text: lists joined, nested maps as JSON (never raw YAML). */
function propertyText(value: JsonValue): string {
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(propertyText).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
function strings(value: JsonValue): string[] {
  if (typeof value === 'string') return [clean(value)];
  if (Array.isArray(value)) return value.flatMap(strings);
  return [];
}
/**
 * `vault` is an Obsidian note's vault name (obsidian_vaults), and `parties` a Teams message's parties
 * (teamsMessageParties: its sender by verified email), which their payloads do not carry.
 */
export function retrievalMetadata(
  r: SourceRecord,
  p: SourcePayload,
  removed = false,
  vault: string | null = null,
  parties: readonly RetrievalIdentifier[] = [],
): RetrievalMetadata {
  requireSource(r.kind === p.source, 'source-mismatch');
  const mailParties = (parties: Extract<SourcePayload, { source: 'gmail' }>['participants']): RetrievalIdentifier[] =>
    parties.map((x) => ({ role: x.role, kind: x.kind, value: clean(x.value), name: nullable(x.name ?? null) }));
  switch (p.source) {
    case 'gmail':
      return {
        source: p.source,
        threadKey: p.threadId === null ? null : scope(r, p.threadId),
        labels: p.labels.map(clean),
        participants: mailParties(p.participants),
      };
    case 'outlook-mail':
      return {
        source: p.source,
        threadKey: p.threadId === null ? null : scope(r, p.threadId),
        folder: clean(p.folder.name),
        participants: mailParties(p.participants),
      };
    case 'apple-mail':
      return {
        source: p.source,
        threadKey: p.threadId === null ? null : scope(r, p.threadId),
        mailbox: clean(p.mailboxKey),
        participants: mailParties(p.participants),
      };
    case 'imessage':
      return {
        source: p.source,
        chatKey: scope(r, p.chatKey),
        chatName: clean(p.chat.name),
        chatIdentifier: clean(p.chat.identifier),
        direction: p.direction,
        participants: p.participants.map((x) => ({
          role: x.role,
          kind: x.handle?.kind ?? 'handle',
          value: clean(x.handle?.value ?? ''),
          name: null,
          self: x.self,
        })),
      };
    // The name is what WhatsApp shows the user for the party: an observed record name, never a card's.
    case 'whatsapp':
      return {
        source: p.source,
        chatKey: scope(r, p.chatKey),
        chatName: clean(p.chat.name),
        chatKind: p.chat.kind,
        direction: p.direction,
        deleted: p.deleted !== null,
        participants: p.participants.map((x) => ({
          role: x.role,
          kind: x.party.kind,
          value: clean(x.party.value),
          name: nullable(x.party.name),
          self: x.self,
        })),
      };
    case 'apple-notes':
      return { source: p.source, folder: nullable(p.folderName), createdAt: p.createdAt, modifiedAt: p.modifiedAt };
    // Vault and vault-relative folder only: an absolute path never leaves the vault binding.
    case 'obsidian':
      return {
        source: p.source,
        vault: clean(vault ?? ''),
        folder: clean(p.folder),
        noteDate: p.noteDate,
        dateSource: p.dateSource,
        createdAt: p.createdAt,
        modifiedAt: p.modifiedAt,
        tags: p.tags.map((t) => clean(t.tag)),
        properties: p.properties.map((x) => ({ name: clean(x.name), value: clean(propertyText(x.value)) })),
      };
    case 'apple-calendar':
      return {
        source: p.source,
        seriesKey: p.seriesId === null ? null : scope(r, p.seriesId),
        calendar: clean(p.calendar.title),
        location: nullable(p.location),
        participants: p.participants.map((x) => ({
          role: x.role,
          kind: /^mailto:/i.test(x.address) && x.value.includes('@') ? 'email' : 'handle',
          value: clean(x.value),
          name: nullable(x.name),
          self: x.self,
          resource: x.resource,
        })),
        start: time(p.start),
        end: time(p.end),
        allDay: p.allDay,
        floating: p.floating,
        cancelled: p.status === 'canceled',
        removed,
      };
    case 'google-calendar':
      return {
        source: p.source,
        seriesKey: p.seriesId === null ? null : scope(r, p.calendarId, p.seriesId),
        calendar: clean(p.calendar.summary),
        location: nullable(p.location),
        participants: p.participants.map((x) => ({
          role: x.role,
          kind: 'email',
          value: clean(x.value),
          name: nullable(x.name),
          self: x.self,
          resource: x.resource,
        })),
        start: time(p.start),
        end: time(p.end),
        allDay: p.allDay,
        cancelled: p.status === 'cancelled',
      };
    case 'google-drive':
      return {
        source: p.source,
        mimeType: clean(p.mimeType),
        description: nullable(p.description),
        ownerNames: p.ownerNames.map(clean),
        ownerEmails: p.ownerEmails.map(clean),
        parentNames: p.parentNames.map(clean),
        createdAt: p.createdAt,
        modifiedAt: p.modifiedAt,
        size: p.size,
      };
    case 'apple-contacts':
      return {
        source: p.source,
        displayName: clean(p.displayName),
        fields: [
          p.fields.givenName,
          p.fields.middleName,
          p.fields.familyName,
          p.fields.namePrefix,
          p.fields.nameSuffix,
          p.fields.nickname,
          p.fields.organization,
          p.fields.jobTitle,
          p.fields.department,
          ...p.fields.urls,
          ...p.fields.postalAddresses,
        ].map(clean),
        identifiers: p.identifiers.map((x) => ({
          role: 'card',
          kind: x.kind,
          value: clean(x.normalizedValue),
          name: nullable(x.label),
        })),
      };
    case 'slack': {
      // Only the real name verifies a Contact (contact-consolidation): with none, the card publishes no name and the
      // display name stays observed (message parties carry it; `fields` keep it searchable).
      if (p.type === 'profile')
        return {
          source: p.source,
          record: 'profile',
          displayName: clean(p.realName ?? ''),
          fields: [p.realName, p.displayName, p.jobTitle].filter((x): x is string => !!x).map(clean),
          identifiers: [
            { role: 'card', kind: 'handle', value: p.handle, name: nullable(p.realName) },
            ...(p.email ? [{ role: 'card' as const, kind: 'email' as const, value: clean(p.email), name: null }] : []),
            ...(p.phone ? [{ role: 'card' as const, kind: 'phone' as const, value: clean(p.phone), name: null }] : []),
          ],
          bot: p.bot,
          deactivated: p.deactivated,
          external: p.external,
          self: p.self,
        };
      // The name is the profile name the message was imported with: an observed record name; the card's real name verifies.
      return {
        source: p.source,
        record: 'message',
        chatKey: scope(r, p.conversationId),
        chatName: clean(p.conversation.name),
        chatKind: p.conversation.kind,
        replyThreadKey: p.threadTs === null ? null : scope(r, p.conversationId, p.threadTs),
        threadRole: p.threadTs === null ? 'none' : p.threadTs === p.ts ? 'parent' : 'reply',
        direction: p.direction,
        system: p.system,
        mentionsSelf: p.mentionsSelf,
        participants: p.participants.map((x) => ({
          role: x.role,
          kind: 'handle',
          value: x.party.value,
          name: nullable(x.party.name),
          self: x.self,
        })),
      };
    }
    case 'teams':
      return {
        source: p.source,
        chatKey: scope(r, p.conversationId),
        chatName: clean(p.conversation.name),
        chatKind: p.conversation.kind,
        replyThreadKey: p.parent === null ? null : scope(r, p.conversationId, p.parent),
        threadRole: p.parent === null ? 'none' : 'reply',
        direction: p.direction,
        mentionsSelf: p.mentionsSelf,
        participants: parties.map((x) => ({ ...x, value: clean(x.value), name: nullable(x.name) })),
      };
    case 'google-contacts':
      return {
        source: p.source,
        displayName: clean(p.displayName),
        fields: Object.entries(p.fields)
          .filter(([key]) => ['names', 'nicknames', 'organizations', 'biographies', 'addresses', 'urls'].includes(key))
          .flatMap(([, entries]) =>
            (entries ?? []).flatMap((field) => googleFields.flatMap((key) => strings(field[key] ?? null))),
          ),
        identifiers: p.identifiers.map((x) => ({
          role: 'card',
          kind: x.kind,
          value: clean(x.normalizedValue),
          name: nullable(x.label),
        })),
      };
  }
}
export function toRetrievalRead(
  record: SourceRecord,
  stored: StoredSource,
  removed = false,
  vault: string | null = null,
  parties: readonly RetrievalIdentifier[] = [],
): RetrievalRead {
  // Body only: per-recipient tracking targets are stripped on the way OUT, so
  // the stored record keeps the provider's real links (retrieval-link-trimming).
  // Titles, previews, participants and typed metadata are untouched.
  return {
    ...stored.normalized,
    body: trimLinks(stored.normalized.body),
    bodyFormat: stored.payload.bodyFormat,
    recordId: record.id,
    accountId: record.account_id,
    source: record.kind,
    revision: record.revision,
    context: stored.payload.context,
    timestamp: stored.payload.timestamp,
    metadata: retrievalMetadata(record, stored.payload, removed, vault, parties),
  };
}
/** A Teams message's parties, read beside its payload (teamsMessageParties); none for any other source. */
function sourceParties(db: Db, record: SourceRecord, stored: StoredSource): RetrievalIdentifier[] {
  return stored.payload.source === 'teams' ? teamsMessageParties(db, record.account_id, stored.payload) : [];
}
export function readRetrievalSource(db: Db, record: SourceRecord): RetrievalRead | undefined {
  if (record.state !== 'live') return;
  const stored = RETRIEVAL_REPOSITORIES[record.kind].readStored(db, record);
  requireSource(stored, 'source-registry-inconsistent');
  const removed =
    record.kind === 'apple-calendar'
      ? (
          db.prepare('SELECT removed_at FROM apple_calendar_events WHERE record_id=?').get(record.id) as {
            removed_at: number | null;
          }
        ).removed_at !== null
      : false;
  return toRetrievalRead(
    record,
    stored,
    removed,
    record.kind === 'obsidian' ? obsidianVaultName(db, record.account_id) : null,
    sourceParties(db, record, stored),
  );
}

/** A retrieval read with what it is: the acquired version its text is and the record's lifecycle. */
export type ProvenancedRetrievalRead = RetrievalRead & RetrievalProvenance;

/**
 * The record's retrievable read (retain-deleted-source-records, design Decision 3), independent of eligibility, which
 * callers check with `sourceEligibleSql(..., 'retrieval')`:
 * - Deleted from Brief: nothing, from the moment the purge was accepted.
 * - Deleted at source: its last acquired version, as the repository stored it, at the registry's current revision
 *   (a registry tombstone or a typed deletion mark never replaces the retained text), with the deletion provenance.
 *   Nothing when no version was retained.
 * - Current and live: the source's own typed read, with its current version (null when acquired before versions
 *   existed and unchanged since).
 * - Anything else (a registry tombstone before this upgrade, an account Delete): nothing.
 */
export function readProvenancedRetrievalSource(db: Db, record: SourceRecord): ProvenancedRetrievalRead | undefined {
  if (!hasLifecycleSchema(db)) {
    const read = readRetrievalSource(db, record);
    return read && { ...read, version: null, sourceStatus: { ...CURRENT_SOURCE_STATUS } };
  }
  const status = getSourceLifecycle(db, record.id);
  if (status?.state === 'deleted-from-brief') return;
  if (status?.state === 'deleted-at-source') {
    const ref = getCurrentSourceVersion(db, record.id);
    const version = ref && readSourceVersion(db, ref);
    if (!ref || !version) return;
    const read = toRetrievalRead(
      record,
      version.value,
      false,
      record.kind === 'obsidian' ? obsidianVaultName(db, record.account_id) : null,
      sourceParties(db, record, version.value),
    );
    // The privacy context is the record's current label (an Obsidian vault relabel, a work-domain change), which the
    // source's own rows keep; the acquired text is the version's.
    const context = RETRIEVAL_REPOSITORIES[record.kind].readStored(db, record)?.payload.context ?? read.context;
    return { ...read, context, version: ref, sourceStatus: status };
  }
  const read = readRetrievalSource(db, record);
  if (!read) return;
  return {
    ...read,
    version: getCurrentSourceVersion(db, record.id),
    sourceStatus: status ?? { ...CURRENT_SOURCE_STATUS },
  };
}

interface ProvenanceRow {
  record_id: string;
  state: SourceLifecycleStatus['state'] | null;
  epoch: number | null;
  deletion_reason: string | null;
  source_deleted_at: number | null;
  observed_at: number | null;
  version_id: string | null;
  version_record: string | null;
  version_revision: number | null;
}

/**
 * Provenance of indexed results, by record id, each with the version its indexed document was built from
 * (`indexedVersions`; null for a document indexed before documents named their version, which then reads the
 * record's current version). A record whose Delete from Brief was accepted is absent: a hit ranked before the purge
 * is dropped before display or model capture. Bounded by the caller's page (at most a few hundred ids).
 */
export function retrievalProvenance(
  db: Db,
  indexedVersions: ReadonlyMap<string, string | null>,
): Map<string, RetrievalProvenance> {
  const out = new Map<string, RetrievalProvenance>();
  if (!indexedVersions.size || !hasLifecycleSchema(db)) {
    for (const id of indexedVersions.keys()) out.set(id, { version: null, sourceStatus: { ...CURRENT_SOURCE_STATUS } });
    return out;
  }
  const read = stmt(
    db,
    `SELECT @id record_id,l.state,l.epoch,l.deletion_reason,l.source_deleted_at,l.observed_at,
       v.id version_id,v.record_id version_record,v.source_revision version_revision
     FROM (SELECT 1) one
     LEFT JOIN source_record_lifecycle l ON l.record_id=@id
     LEFT JOIN source_record_versions v ON v.id=coalesce(@indexed,l.current_version_id) AND v.record_id=@id`,
  );
  for (const [id, indexed] of indexedVersions) {
    const row = read.get({ id, indexed }) as ProvenanceRow;
    if (row.state === 'deleted-from-brief') continue;
    const version: SourceVersionRef | null =
      row.version_id !== null && row.version_revision !== null
        ? { recordId: id, versionId: row.version_id, sourceRevision: row.version_revision }
        : null;
    out.set(id, {
      version,
      sourceStatus:
        row.state === null
          ? { ...CURRENT_SOURCE_STATUS }
          : {
              state: row.state,
              epoch: row.epoch ?? 0,
              reason: row.deletion_reason,
              sourceDeletedAt: row.source_deleted_at,
              observedAt: row.observed_at,
            },
    });
  }
  return out;
}

/** The same account-mode and retrieval checks as get_record, without reading the body. */
export function availableAskContextRecord(db: Db, id: string): boolean {
  const row = stmt(
    db,
    `SELECT r.account_id AS accountId FROM source_records r
    JOIN source_connections c ON c.account_id=r.account_id
    WHERE r.id=? AND ${sourceEligibleSql('r', 'c', 'retrieval', db)}`,
  ).get(id) as { accountId: string } | undefined;
  return !!row && accountInMode(db, row.accountId);
}
