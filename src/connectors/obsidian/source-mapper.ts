/**
 * One Obsidian note file → one source payload (add-obsidian-source). Vault-
 * neutral (D94): no property name is assumed except `tags` (Obsidian's own)
 * and `date`/`day` for the note date (D101, Dataview's rule). Plugin syntax
 * stays text.
 */
import { parseDocument } from 'yaml';
import { allDayKey } from '../../shared/web/allDayDate';
import { civilDateAt } from '../../shared/node/time';
import { MAX_PREVIEW_CHARS } from '../../shared/node/markdown';
import {
  extractInlineFields,
  extractInlineTags,
  extractWikiLinks,
  obsidianContentText,
  readableMarkdown,
  splitFrontmatter,
  storedWikiLinks,
} from '../../shared/web/obsidianMarkdown';
import type {
  JsonValue,
  ObsidianDateSource,
  ObsidianLink,
  ObsidianProperty,
  ObsidianPropertyType,
  ObsidianTag,
  SourceContext,
  SourcePayloads,
} from '../../source/contract';

export type ObsidianPayload = SourcePayloads['obsidian'];

export interface NoteFileFacts {
  accountKey: string;
  nativeKey: string;
  context: SourceContext;
  /** Vault-relative, NFC. */
  path: string;
  mtimeMs: number;
  birthtimeMs: number;
  sha256: string | null;
  /** The file's text, or why there is none (D95: never a partial body). */
  read: { state: 'ok'; text: string } | { state: 'not-downloaded' | 'failed' };
  /** The Mac's zone, for the modification-day fallback; injected by tests. */
  timeZone?: string;
}

// ─── Properties ─────────────────────────────────────────────────────────────

/** A YAML value as JSON: non-finite numbers become text, since JSON cannot hold them. */
function toJson(value: unknown, depth = 0): JsonValue {
  if (depth > 24) return null;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map((v) => toJson(v, depth + 1));
  if (typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v, depth + 1)]));
  return String(value);
}

/** `YYYY-MM-DD` at the start of a text, as a real calendar day, or null. A month alone never counts. */
export function leadingIsoDay(text: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?!\d)/.exec(text.trim().slice(0, 40));
  return m && realDay(m[1]!) ? m[1]! : null;
}
function realDay(date: string): boolean {
  try {
    allDayKey(date);
    return true;
  } catch {
    return false;
  }
}

function propertyType(value: JsonValue): ObsidianPropertyType {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'list';
  if (typeof value === 'object') return 'object';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && realDay(text)) return 'date';
  if (text.length <= 40 && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) && realDay(text.slice(0, 10)))
    return 'datetime';
  return 'text';
}

/** The note's YAML properties, in the order written, with names as written. */
export function parseProperties(yaml: string | null): {
  properties: ObsidianProperty[];
  state: ObsidianPayload['propertiesState'];
} {
  if (yaml === null) return { properties: [], state: 'none' };
  if (yaml.trim() === '') return { properties: [], state: 'ok' };
  try {
    const doc = parseDocument(yaml, { schema: 'core', uniqueKeys: true });
    if (doc.errors.length) return { properties: [], state: 'invalid' };
    const value = doc.toJS({ maxAliasCount: 100 }) as unknown;
    if (value === null || value === undefined) return { properties: [], state: 'ok' };
    if (typeof value !== 'object' || Array.isArray(value)) return { properties: [], state: 'invalid' };
    const properties = Object.entries(value as Record<string, unknown>)
      .filter(([name]) => name.length > 0)
      .map(([name, raw]) => {
        const json = toJson(raw);
        return { name, type: propertyType(json), value: json };
      });
    return { properties, state: 'ok' };
  } catch {
    return { properties: [], state: 'invalid' };
  }
}

// ─── Tags and links ─────────────────────────────────────────────────────────

function propertyTags(properties: readonly ObsidianProperty[]): string[] {
  const out: string[] = [];
  for (const p of properties) {
    const key = p.name.toLowerCase();
    if (key !== 'tags' && key !== 'tag') continue;
    const values = Array.isArray(p.value) ? p.value : [p.value];
    for (const v of values) {
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      for (const part of String(v).split(/[,\s]+/)) {
        const tag = part.replace(/^#/, '');
        if (tag) out.push(tag);
      }
    }
  }
  return out;
}

function strings(value: JsonValue): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

/** Tags once per origin, first spelling kept, in order. */
function uniqueTags(tags: readonly string[], origin: ObsidianTag['origin']): ObsidianTag[] {
  const seen = new Set<string>();
  const out: ObsidianTag[] = [];
  for (const tag of tags) {
    const key = tag.normalize('NFC').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tag, origin });
  }
  return out;
}

// ─── The note date (D101) ───────────────────────────────────────────────────

/** A field value's day: a text starting with an ISO date, a list's first element, or a date inside a link. */
function dayOfValue(value: JsonValue): string | null {
  if (Array.isArray(value)) return value.length ? dayOfValue(value[0]!) : null;
  if (typeof value !== 'string') return null;
  if (value.includes('[[')) {
    for (const link of extractWikiLinks(value)) {
      for (const part of [link.target, link.subpath, link.display]) {
        const m = part ? /\d{4}-\d{2}-\d{2}/.exec(part) : null;
        if (m && realDay(m[0])) return m[0];
      }
    }
    return null;
  }
  return leadingIsoDay(value);
}

/** The first `YYYY-MM-DD`, else the first `YYYYMMDD`, anywhere in a title (Dataview's `extractDate`). */
export function dayOfTitle(title: string): string | null {
  const dashed = /\d{4}-\d{2}-\d{2}/.exec(title);
  if (dashed && realDay(dashed[0])) return dashed[0];
  const packed = /\d{8}/.exec(title);
  if (packed) {
    const day = `${packed[0].slice(0, 4)}-${packed[0].slice(4, 6)}-${packed[0].slice(6, 8)}`;
    if (realDay(day)) return day;
  }
  return null;
}

export function noteDate(input: {
  properties: readonly ObsidianProperty[];
  content: string;
  title: string;
  mtimeMs: number;
  timeZone?: string | undefined;
}): { noteDate: string; dateSource: ObsidianDateSource } {
  const named = (key: string): boolean => {
    const k = key.trim().toLowerCase();
    return k === 'date' || k === 'day';
  };
  for (const p of input.properties) {
    if (!named(p.name)) continue;
    const day = dayOfValue(p.value);
    if (day) return { noteDate: day, dateSource: 'property' };
  }
  for (const f of extractInlineFields(input.content)) {
    if (!named(f.key)) continue;
    const day = dayOfValue(f.value);
    if (day) return { noteDate: day, dateSource: 'inline-field' };
  }
  const fromTitle = dayOfTitle(input.title);
  if (fromTitle) return { noteDate: fromTitle, dateSource: 'file-name' };
  const zone = input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { noteDate: civilDateAt(input.mtimeMs, zone), dateSource: 'modified' };
}

// ─── The payload ────────────────────────────────────────────────────────────

export function titleOfPath(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

export function mapObsidianNote(f: NoteFileFacts): ObsidianPayload {
  const slash = f.path.lastIndexOf('/');
  const title = titleOfPath(f.path);
  const text = f.read.state === 'ok' ? f.read.text : '';
  const { yaml, body } = splitFrontmatter(text);
  const { properties, state: propertiesState } = parseProperties(yaml);
  const content = obsidianContentText(text);
  const propertyLinks: ObsidianLink[] = properties
    .flatMap((p) => strings(p.value))
    .filter((s) => s.includes('[['))
    .flatMap((s) => storedWikiLinks(extractWikiLinks(s)).map((l) => ({ ...l, origin: 'property' as const })));
  const bodyLinks: ObsidianLink[] = storedWikiLinks(extractWikiLinks(content)).map((l) => ({
    ...l,
    origin: 'body' as const,
  }));
  const tags = [...uniqueTags(propertyTags(properties), 'property'), ...uniqueTags(extractInlineTags(content), 'body')];
  const date = noteDate({ properties, content, title, mtimeMs: f.mtimeMs, timeZone: f.timeZone });
  const bodyStatus: ObsidianPayload['bodyStatus'] =
    f.read.state === 'not-downloaded'
      ? 'not-downloaded'
      : f.read.state === 'failed'
        ? 'failed'
        : body.trim() === ''
          ? 'source-empty'
          : 'ok';
  const preview = readableMarkdown(content, { obsidian: true }).slice(0, MAX_PREVIEW_CHARS);
  return {
    source: 'obsidian',
    nativeKey: f.nativeKey,
    accountKey: f.accountKey,
    context: f.context,
    path: f.path,
    folder: slash < 0 ? '' : f.path.slice(0, slash),
    title,
    createdAt: Number.isFinite(f.birthtimeMs) && f.birthtimeMs > 0 ? Math.floor(f.birthtimeMs) : null,
    modifiedAt: Math.floor(f.mtimeMs),
    noteDate: date.noteDate,
    dateSource: date.dateSource,
    timestamp: allDayKey(date.noteDate),
    properties,
    propertiesState,
    tags,
    links: [...propertyLinks, ...bodyLinks],
    removedAt: null,
    removedReason: null,
    body: text,
    bodyFormat: 'markdown',
    bodyStatus,
    ...(preview ? { preview } : {}),
    ...(f.sha256 ? { providerRevision: f.sha256 } : {}),
  };
}
