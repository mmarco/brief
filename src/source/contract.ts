/**
 * SQLite source boundary. Dates are epoch milliseconds; no tokens or native objects.
 *
 * The envelope and its dispatch live here. Each kind's payload type and its
 * own checks live in `payloads/<kind>.ts`, registered once in
 * `PAYLOAD_VALIDATORS` (`payloads/index.ts`); the checks they share live in
 * `checks.ts` and `payloads/base.ts`. Everything is re-exported from here, so
 * importers name only this module (refactoring-roadmap-2026-10 S3).
 */
import { assertJson, date, key, list, object, requireSource, SourceContractError, type JsonValue } from './checks';
import type { SourceKind } from './kinds';
import { isSetAsideKind, type SetAsideItem, type SetAsideKind } from './itemErrors';
import { failureScope, isFailureCode } from '../shared/web/sourceFailureCodes';
import { validateBasePayload } from './payloads/base';
import { PAYLOAD_VALIDATORS, type PayloadValidator, type SourcePayloads } from './payloads';
export { SOURCE_KINDS, type SourceKind } from './kinds';
export { SET_ASIDE_KINDS, SourceItemError, type SetAsideItem, type SetAsideKind } from './itemErrors';
export { assertJson, requireSource, SourceContractError, type JsonValue } from './checks';
export { BODY_STATES, type BasePayload, type LabeledValue, type SourceContext } from './payloads/base';
export type { MailFields, SourceParticipant } from './payloads/mailFields';
export { PAYLOAD_VALIDATORS, type PayloadValidator, type SourcePayloads } from './payloads';
export * from './payloads/apple-calendar';
export * from './payloads/apple-contacts';
export * from './payloads/apple-mail';
export * from './payloads/apple-notes';
export * from './payloads/gmail';
export * from './payloads/google-calendar';
export * from './payloads/google-contacts';
export * from './payloads/google-drive';
export * from './payloads/imessage';
export * from './payloads/obsidian';
export * from './payloads/outlook-mail';
export * from './payloads/slack';
export * from './payloads/teams';
export * from './payloads/whatsapp';
export type SourcePayload = SourcePayloads[SourceKind];
export type SourceMutation =
  | {
      type: 'upsert';
      payload: SourcePayload;
    }
  | {
      type: 'delete';
      nativeKey: string;
    }
  | {
      /**
       * The source's owner confirmed the account no longer reaches this record (complete-uat-ws05-search-drive D4,
       * REV-28): Access lost, not a deletion. Only Google Drive sends it, in a batch.
       */
      type: 'access-lost';
      nativeKey: string;
    };
/** The native key a mutation is about. */
export const mutationKey = (m: SourceMutation): string => (m.type === 'upsert' ? m.payload.nativeKey : m.nativeKey);
/** The sources whose owner can confirm Access lost (complete-uat-ws05-search-drive D4). */
export const ACCESS_LOST_SOURCES: ReadonlySet<SourceKind> = new Set<SourceKind>(['google-drive']);
export type SnapshotScope =
  | {
      kind: 'account';
    }
  | {
      kind: 'time';
      version: 1;
      start: number;
      end: number;
    };
export type PublicationPolicy = 'per-page' | 'on-complete';
export interface EnvelopeIdentity {
  contractVersion: 1;
  source: SourceKind;
  accountId: string;
  streamId: string;
  ingestionOperationId: string;
  generation: number;
  batchId: string;
  sequence: number;
  checkpoint: JsonValue;
}
export type SourceEnvelope = EnvelopeIdentity &
  (
    | {
        type: 'batch';
        mutations: SourceMutation[];
        terminal: boolean;
        /** The items that this page set aside (make-source-imports-resilient D4). Committed with the page. */
        setAside?: SetAsideItem[];
        /** Read-only observations may cover held messages without a content mutation. */
        chatReads?: Array<{ nativeKey: string; read: boolean; observedAt: number }>;
        /** The set-aside items that this page read after all. Their rows go in the same transaction. */
        restored?: Array<{ kind: SetAsideKind; key: string }>;
      }
    | {
        type: 'snapshot-begin';
        snapshotId: string;
        scope: SnapshotScope;
        policy: PublicationPolicy;
      }
    | {
        type: 'snapshot-page';
        snapshotId: string;
        mutations: Array<{
          type: 'upsert';
          payload: SourcePayload;
        }>;
      }
    | {
        type: 'snapshot-complete';
        snapshotId: string;
        scope: SnapshotScope;
        pageDigests: string[];
        authoritative: true;
      }
  );
export interface CommittedAcknowledgment {
  state: 'committed';
  batchId: string;
  sequence: number;
  checkpoint: JsonValue;
}
export interface ReceivedProgress {
  state: 'received';
  batchId: string;
  sequence: number;
}
export interface SourceProgressPort {
  committed(result: CommittedAcknowledgment): void;
  received(result: ReceivedProgress): void;
}
export function validateScope(value: unknown): asserts value is SnapshotScope {
  object(value);
  if (value.kind === 'account') return;
  requireSource(value.kind === 'time' && value.version === 1, 'unsupported-scope');
  date(value.start);
  date(value.end);
  requireSource(Number(value.start) < Number(value.end), 'invalid-scope');
}
export function validatePayload(value: unknown, source: SourceKind): asserts value is SourcePayload {
  validateBasePayload(value, source);
  const validate: PayloadValidator = PAYLOAD_VALIDATORS[source];
  validate(value);
}
/** True for a non-empty string. */
const filled = (value: unknown): boolean => typeof value === 'string' && value.length > 0;
/**
 * The set-aside fields of a batch (make-source-imports-resilient D4): each kind is known, each key is not empty, and each
 * code is in the shared table with the scope `item`. Any other envelope carries neither field.
 */
function validateSetAside(value: Record<string, unknown>): void {
  const { setAside, restored, chatReads } = value;
  if (chatReads !== undefined) {
    requireSource(
      value.type === 'batch' &&
        (value.source === 'imessage' || value.source === 'whatsapp') &&
        Array.isArray(chatReads),
      'invalid-mutation',
    );
    for (const item of chatReads as unknown[]) {
      requireSource(item !== null && typeof item === 'object' && !Array.isArray(item), 'invalid-mutation');
      const { nativeKey, read, observedAt } = item as Record<string, unknown>;
      requireSource(
        filled(nativeKey) && typeof read === 'boolean' && Number.isSafeInteger(observedAt) && Number(observedAt) >= 0,
        'invalid-mutation',
      );
    }
  }
  if (value.type !== 'batch') {
    requireSource(setAside === undefined && restored === undefined, 'invalid-mutation');
    return;
  }
  if (setAside !== undefined) {
    requireSource(Array.isArray(setAside), 'invalid-mutation');
    for (const item of setAside as unknown[]) {
      requireSource(item !== null && typeof item === 'object' && !Array.isArray(item), 'invalid-mutation');
      const { kind, key: itemKey, containerKey, code } = item as Record<string, unknown>;
      requireSource(
        isSetAsideKind(kind) &&
          filled(itemKey) &&
          (containerKey === undefined || filled(containerKey)) &&
          isFailureCode(code) &&
          failureScope(code) === 'item',
        'invalid-mutation',
      );
    }
  }
  if (restored !== undefined) {
    requireSource(Array.isArray(restored), 'invalid-mutation');
    for (const item of restored as unknown[]) {
      requireSource(item !== null && typeof item === 'object' && !Array.isArray(item), 'invalid-mutation');
      const { kind, key: itemKey } = item as Record<string, unknown>;
      requireSource(isSetAsideKind(kind) && filled(itemKey), 'invalid-mutation');
    }
  }
}
export function validateEnvelope(
  value: unknown,
  account: {
    id: string;
    source: SourceKind;
  },
): asserts value is SourceEnvelope {
  assertJson(value);
  object(value);
  requireSource(value.contractVersion === 1, 'unsupported-contract');
  requireSource(value.accountId === account.id && value.source === account.source, 'account-mismatch');
  for (const field of ['streamId', 'ingestionOperationId', 'batchId']) key(value[field]);
  requireSource(
    Number.isSafeInteger(value.generation) &&
      Number(value.generation) >= 0 &&
      Number.isSafeInteger(value.sequence) &&
      Number(value.sequence) >= 0,
    'invalid-sequence',
  );
  assertJson(value.checkpoint);
  requireSource(Buffer.byteLength(JSON.stringify(value.checkpoint)) <= 65536, 'checkpoint-limit');
  validateSetAside(value);
  switch (value.type) {
    case 'batch':
    case 'snapshot-page':
      list(value.mutations);
      for (const mutation of value.mutations) {
        object(mutation);
        if (mutation.type === 'upsert') validatePayload(mutation.payload, account.source);
        else {
          requireSource(
            value.type === 'batch' &&
              (mutation.type === 'delete' ||
                (mutation.type === 'access-lost' && ACCESS_LOST_SOURCES.has(account.source))),
            'invalid-mutation',
          );
          key(mutation.nativeKey);
        }
      }
      if (value.type === 'batch') requireSource(typeof value.terminal === 'boolean', 'invalid-terminal');
      else key(value.snapshotId);
      break;
    case 'snapshot-begin':
      key(value.snapshotId);
      validateScope(value.scope);
      requireSource(
        typeof value.policy === 'string' && ['per-page', 'on-complete'].includes(value.policy),
        'invalid-policy',
      );
      break;
    case 'snapshot-complete':
      key(value.snapshotId);
      validateScope(value.scope);
      requireSource(value.authoritative === true, 'incomplete-authority');
      list(value.pageDigests);
      value.pageDigests.forEach(key);
      break;
    default:
      throw new SourceContractError('invalid-event');
  }
}
