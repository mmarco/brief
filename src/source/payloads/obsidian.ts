/** obsidian source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import {
  requireSource,
  object,
  key,
  optionalDate,
  nullableText,
  list,
  allDayKeyOrNull,
  type PayloadFields,
  type JsonValue,
} from '../checks';
import type { BasePayload } from './base';
/** Where an Obsidian note's date came from (D101), in the order Brief looks. */
export const OBSIDIAN_DATE_SOURCES = ['property', 'inline-field', 'file-name', 'modified'] as const;
export type ObsidianDateSource = (typeof OBSIDIAN_DATE_SOURCES)[number];
/** Why a stored note is marked removed (D98, D102). */
export const OBSIDIAN_REMOVED_REASONS = ['missing', 'excluded'] as const;
export type ObsidianRemovedReason = (typeof OBSIDIAN_REMOVED_REASONS)[number];
/**
 * A YAML property's type, as the note wrote it. JSON has no date, so a date
 * keeps its text with the type saying so; `object` and `null` cover YAML that
 * Obsidian's own property types do not name.
 */
export const OBSIDIAN_PROPERTY_TYPES = [
  'text',
  'number',
  'boolean',
  'date',
  'datetime',
  'list',
  'object',
  'null',
] as const;
export type ObsidianPropertyType = (typeof OBSIDIAN_PROPERTY_TYPES)[number];
/** One property, in the order written, with its name exactly as written. */
export interface ObsidianProperty {
  name: string;
  type: ObsidianPropertyType;
  value: JsonValue;
}
export interface ObsidianTag {
  /** As written, without the leading `#`. */
  tag: string;
  origin: 'property' | 'body';
}
/**
 * One `[[link]]` or `![[embed]]`, raw from the note's text. Its resolution is
 * not part of the payload: a resolution pass stores it beside the link (D97).
 */
export interface ObsidianLink {
  target: string;
  /** `#heading` or `#^block`, without the `#`. */
  subpath: string | null;
  display: string | null;
  embed: boolean;
  origin: 'property' | 'body';
}
/**
 * One Markdown note in a vault. `nativeKey` is `note:<uuid>`, minted when
 * Brief first sees the note, so a move or rename keeps the record (D99);
 * `path` is where the note is now. `timestamp` is the all-day date key of
 * `noteDate` (D101). A removed note keeps its last text and carries
 * `removedAt` with its reason (D98, D102). No participants: a note never
 * becomes a Contact.
 */
export type ObsidianPayload = BasePayload & {
  source: 'obsidian';
  /** `obsidian:<canonical vault path>`; guards cross-account writes. */
  accountKey: string;
  /** Vault-relative, NFC, case kept, `/`-separated. */
  path: string;
  /** Vault-relative folder of `path`; '' at the vault root. */
  folder: string;
  createdAt: number | null;
  modifiedAt: number | null;
  /** `YYYY-MM-DD`, a calendar day. */
  noteDate: string;
  dateSource: ObsidianDateSource;
  properties: ObsidianProperty[];
  propertiesState: 'none' | 'ok' | 'invalid';
  tags: ObsidianTag[];
  links: ObsidianLink[];
  removedAt: number | null;
  removedReason: ObsidianRemovedReason | null;
};
/** The `obsidian` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateObsidianPayload(value: PayloadFields): asserts value is PayloadFields & ObsidianPayload {
  requireSource(
    /^note:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(value.nativeKey)),
    'invalid-obsidian-note-key',
  );
  requireSource(
    typeof value.accountKey === 'string' && /^obsidian:(?:\/|[A-Za-z]:[\\/])/.test(value.accountKey),
    'invalid-obsidian-account',
  );
  key(value.path);
  const path = value.path as string;
  requireSource(
    path === path.normalize('NFC') &&
      !path.startsWith('/') &&
      !path.endsWith('/') &&
      /\.md$/i.test(path) &&
      path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !part.startsWith('.')),
    'invalid-obsidian-path',
  );
  const slash = path.lastIndexOf('/');
  requireSource(value.folder === (slash < 0 ? '' : path.slice(0, slash)), 'invalid-obsidian-folder');
  requireSource(value.title === path.slice(slash + 1, -3), 'invalid-obsidian-title');
  optionalDate(value.createdAt);
  optionalDate(value.modifiedAt);
  requireSource(
    typeof value.noteDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.noteDate),
    'invalid-obsidian-date',
  );
  requireSource(
    value.timestamp !== null && value.timestamp === allDayKeyOrNull(value.noteDate),
    'invalid-obsidian-date',
  );
  requireSource(
    OBSIDIAN_DATE_SOURCES.some((d) => d === value.dateSource),
    'invalid-obsidian-date',
  );
  requireSource(
    value.propertiesState === 'none' || value.propertiesState === 'ok' || value.propertiesState === 'invalid',
    'invalid-obsidian-properties',
  );
  list(value.properties);
  requireSource(value.propertiesState === 'ok' || value.properties.length === 0, 'invalid-obsidian-properties');
  const names = new Set<string>();
  for (const property of value.properties) {
    object(property);
    key(property.name);
    requireSource(!names.has(property.name as string), 'duplicate-obsidian-property');
    names.add(property.name as string);
    requireSource(
      OBSIDIAN_PROPERTY_TYPES.some((t) => t === property.type),
      'invalid-obsidian-properties',
    );
  }
  const origin = (o: unknown): void => requireSource(o === 'property' || o === 'body', 'invalid-obsidian-origin');
  list(value.tags);
  for (const tag of value.tags) {
    object(tag);
    key(tag.tag);
    origin(tag.origin);
  }
  list(value.links);
  for (const link of value.links) {
    object(link);
    key(link.target);
    nullableText(link.subpath);
    nullableText(link.display);
    requireSource(typeof link.embed === 'boolean', 'invalid-obsidian-link');
    origin(link.origin);
  }
  optionalDate(value.removedAt);
  requireSource(
    value.removedAt === null
      ? value.removedReason === null
      : OBSIDIAN_REMOVED_REASONS.some((r) => r === value.removedReason),
    'invalid-obsidian-removal',
  );
}
