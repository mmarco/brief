/**
 * The schema of the contributor's decisions for the personal test profiles (add-personal-test-profiles design D2):
 * types, constants and the pure check. The setup routine (scripts/personal-profiles/decisions.ts) reads and writes the
 * file; the live test send guard of the app (src/main/liveTestGuard.ts, design D12) reads its allowlist. The file holds
 * personal values (the allowlist), so a refusal names the field and the reason, and never a value.
 */
import { isAbsolute } from 'node:path';
import { isDescriptorSource, type SourceKind } from '../web/sourceDescriptors';

export const DECISIONS_VERSION = 1;
export const DEFAULT_SAMPLE_FRACTION = 0.1;
export const DEFAULT_SEND_LIMIT = 5;
/** The allowlist value that names the account's own conversation (notes to self). */
export const SELF = 'self';

export interface AllowlistEntry {
  /** The name that specs use for this recipient, for example `email`. */
  role: string;
  sourceKind: SourceKind;
  /** An address, a phone number, a Slack member, or `self`. */
  value: string;
  /** The provider id of a Slack member or a `self` entry, stored after the sign-in on the live profile. */
  providerId?: string;
}

export interface DateWindow {
  /** The first day, `YYYY-MM-DD`. */
  from?: string;
  /** The last day, `YYYY-MM-DD`. */
  to?: string;
}

export interface PersonalDecisions {
  version: typeof DECISIONS_VERSION;
  /** The Brief profile directory that the routine reads. */
  sourceProfile: string;
  /** The share of the source rows that the fixture keeps, more than 0 and at most 1. */
  sampleFraction: number;
  dateWindow?: DateWindow;
  /** The source kinds that the fixture keeps. */
  fixtureSourceKinds: SourceKind[];
  /** The source kinds that the live tests can send from. */
  liveSendSourceKinds: SourceKind[];
  allowlist: AllowlistEntry[];
  /** The most sends in one app run. */
  sendLimit: number;
}

/** The fields that the setup routine asks for, in question order. */
export const DECISION_FIELDS = [
  'sourceProfile',
  'sampleFraction',
  'fixtureSourceKinds',
  'liveSendSourceKinds',
  'allowlist',
  'sendLimit',
] as const;
export type DecisionField = (typeof DECISION_FIELDS)[number];

export type PartialDecisions = Partial<PersonalDecisions>;

export type DecisionsRefusal =
  | 'malformed'
  | 'field-unknown'
  | 'field-missing'
  | 'version-unknown'
  | 'source-profile-invalid'
  | 'sample-fraction-invalid'
  | 'date-window-invalid'
  | 'source-kinds-empty'
  | 'source-kind-missing'
  | 'source-kind-unknown'
  | 'source-kind-not-live'
  | 'role-missing'
  | 'role-duplicate'
  | 'value-missing'
  | 'provider-id-invalid'
  | 'allowlist-empty'
  | 'send-limit-invalid'
  | 'file-link'
  | 'file-mode';

/** A refusal of the decisions. The message names the field and the reason, never a value of the file. */
export class DecisionsError extends Error {
  constructor(
    readonly reason: DecisionsRefusal,
    readonly field: string,
  ) {
    super(`decisions: ${field}: ${reason}`);
    this.name = 'DecisionsError';
  }
}

const KNOWN_FIELDS = new Set<string>(['version', 'dateWindow', ...DECISION_FIELDS]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSourceKind(value: unknown): value is SourceKind {
  return typeof value === 'string' && isDescriptorSource(value);
}

function sourceKinds(value: unknown, field: string): SourceKind[] {
  if (!Array.isArray(value)) throw new DecisionsError('malformed', field);
  return value.map((kind, index) => {
    if (!isSourceKind(kind)) throw new DecisionsError('source-kind-unknown', `${field}[${index}]`);
    return kind;
  });
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function dateWindow(value: unknown): DateWindow {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'from' && key !== 'to'))
    throw new DecisionsError('date-window-invalid', 'dateWindow');
  const { from, to } = value;
  if (from === undefined && to === undefined) throw new DecisionsError('date-window-invalid', 'dateWindow');
  if ((from !== undefined && !validDate(from)) || (to !== undefined && !validDate(to)))
    throw new DecisionsError('date-window-invalid', 'dateWindow');
  if (from !== undefined && to !== undefined && from > to)
    throw new DecisionsError('date-window-invalid', 'dateWindow');
  return { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
}

function allowlist(value: unknown, live: SourceKind[] | undefined): AllowlistEntry[] {
  if (!Array.isArray(value)) throw new DecisionsError('malformed', 'allowlist');
  if (value.length === 0) throw new DecisionsError('allowlist-empty', 'allowlist');
  const roles = new Set<string>();
  return value.map((entry, index) => {
    const field = `allowlist[${index}]`;
    if (!isRecord(entry)) throw new DecisionsError('malformed', field);
    for (const key of Object.keys(entry))
      if (!['role', 'sourceKind', 'value', 'providerId'].includes(key))
        throw new DecisionsError('field-unknown', `${field}.${key}`);
    const { role, sourceKind, value: recipient, providerId } = entry;
    if (typeof role !== 'string' || role.trim() === '') throw new DecisionsError('role-missing', `${field}.role`);
    if (roles.has(role)) throw new DecisionsError('role-duplicate', `${field}.role`);
    roles.add(role);
    if (sourceKind === undefined) throw new DecisionsError('source-kind-missing', `${field}.sourceKind`);
    if (!isSourceKind(sourceKind)) throw new DecisionsError('source-kind-unknown', `${field}.sourceKind`);
    if (live && !live.includes(sourceKind)) throw new DecisionsError('source-kind-not-live', `${field}.sourceKind`);
    if (typeof recipient !== 'string' || recipient.trim() === '')
      throw new DecisionsError('value-missing', `${field}.value`);
    if (providerId !== undefined && (typeof providerId !== 'string' || providerId.trim() === ''))
      throw new DecisionsError('provider-id-invalid', `${field}.providerId`);
    return {
      role,
      sourceKind,
      value: recipient.trim(),
      ...(providerId !== undefined ? { providerId: providerId.trim() } : {}),
    };
  });
}

/**
 * Checks decisions read from JSON. With `partial`, an absent field is allowed (the setup routine asks for it), but a
 * field that is present must be valid. Without it, every field of `DECISION_FIELDS` must be present.
 */
export function parseDecisions(value: unknown): PersonalDecisions;
export function parseDecisions(value: unknown, options: { partial: true }): PartialDecisions;
export function parseDecisions(value: unknown, options: { partial?: boolean } = {}): PartialDecisions {
  if (!isRecord(value)) throw new DecisionsError('malformed', 'decisions');
  for (const key of Object.keys(value)) if (!KNOWN_FIELDS.has(key)) throw new DecisionsError('field-unknown', key);
  if (value.version !== undefined && value.version !== DECISIONS_VERSION)
    throw new DecisionsError('version-unknown', 'version');
  if (!options.partial) {
    if (value.version === undefined) throw new DecisionsError('field-missing', 'version');
    for (const field of DECISION_FIELDS)
      if (value[field] === undefined) throw new DecisionsError('field-missing', field);
  }
  const result: PartialDecisions = { version: DECISIONS_VERSION };
  if (value.sourceProfile !== undefined) {
    if (typeof value.sourceProfile !== 'string' || !isAbsolute(value.sourceProfile))
      throw new DecisionsError('source-profile-invalid', 'sourceProfile');
    result.sourceProfile = value.sourceProfile;
  }
  if (value.sampleFraction !== undefined) {
    const fraction = value.sampleFraction;
    if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction <= 0 || fraction > 1)
      throw new DecisionsError('sample-fraction-invalid', 'sampleFraction');
    result.sampleFraction = fraction;
  }
  if (value.dateWindow !== undefined) result.dateWindow = dateWindow(value.dateWindow);
  if (value.fixtureSourceKinds !== undefined) {
    result.fixtureSourceKinds = sourceKinds(value.fixtureSourceKinds, 'fixtureSourceKinds');
    if (result.fixtureSourceKinds.length === 0) throw new DecisionsError('source-kinds-empty', 'fixtureSourceKinds');
  }
  if (value.liveSendSourceKinds !== undefined)
    result.liveSendSourceKinds = sourceKinds(value.liveSendSourceKinds, 'liveSendSourceKinds');
  if (value.allowlist !== undefined) result.allowlist = allowlist(value.allowlist, result.liveSendSourceKinds);
  if (value.sendLimit !== undefined) {
    const limit = value.sendLimit;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0)
      throw new DecisionsError('send-limit-invalid', 'sendLimit');
    result.sendLimit = limit;
  }
  return result;
}

/** The fields that the decisions do not have yet, in question order. */
export function missingDecisions(decisions: PartialDecisions): DecisionField[] {
  return DECISION_FIELDS.filter((field) => decisions[field] === undefined);
}

/** The file mode that the decisions file must have: read and write for the owner only. */
export const DECISIONS_FILE_MODE = 0o600;

/**
 * Checks the file facts before a read: a link, a file that is not a regular file, and a mode other than 0600 are
 * refused. The setup routine and the live test send guard use the same rule.
 */
export function checkDecisionsFileFacts(facts: { isSymbolicLink(): boolean; isFile(): boolean; mode: number }): void {
  if (facts.isSymbolicLink() || !facts.isFile()) throw new DecisionsError('file-link', 'decisions.json');
  if ((facts.mode & 0o777) !== DECISIONS_FILE_MODE) throw new DecisionsError('file-mode', 'decisions.json');
}

/** Parses the text of a decisions file. Text that is not JSON is refused as `malformed`. */
export function decisionsFromText(text: string): PersonalDecisions;
export function decisionsFromText(text: string, options: { partial: true }): PartialDecisions;
export function decisionsFromText(text: string, options: { partial?: boolean } = {}): PartialDecisions {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DecisionsError('malformed', 'decisions.json');
  }
  return options.partial ? parseDecisions(json, { partial: true }) : parseDecisions(json);
}
