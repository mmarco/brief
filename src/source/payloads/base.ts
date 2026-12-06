/** The fields and checks every source payload shares (refactoring-roadmap-2026-10 S3). */
import type { ContentBodyStatus } from '../../shared/web/types';
import {
  assertJson,
  key,
  nullableText,
  object,
  optionalDate,
  requireSource,
  text,
  type PayloadFields,
} from '../checks';
import type { SourceKind } from '../kinds';
export type SourceContext = 'personal' | 'work' | 'ambiguous';
export const BODY_STATES: readonly ContentBodyStatus[] = [
  'ok',
  'source-empty',
  'not-downloaded',
  'partial',
  'encrypted',
  'failed',
];
export interface LabeledValue {
  label: string | null;
  value: string;
}
export interface BasePayload {
  nativeKey: string;
  context: SourceContext;
  title: string | null;
  timestamp: number | null;
  body: string;
  /** `markdown` is Obsidian's only, and only Obsidian's (D96). */
  bodyFormat: 'html' | 'text' | 'markdown';
  bodyStatus: ContentBodyStatus;
  preview?: string;
  deepLink?: string;
  providerRevision?: string;
}
/** The envelope-level payload checks, before the kind's own (`PAYLOAD_VALIDATORS`). */
export function validateBasePayload(value: unknown, source: SourceKind): asserts value is PayloadFields {
  assertJson(value);
  object(value);
  requireSource(value.source === source, 'source-mismatch');
  key(value.nativeKey);
  requireSource(
    typeof value.context === 'string' && ['personal', 'work', 'ambiguous'].includes(value.context),
    'invalid-context',
  );
  nullableText(value.title);
  optionalDate(value.timestamp);
  text(value.body);
  requireSource(
    source === 'obsidian'
      ? value.bodyFormat === 'markdown'
      : value.bodyFormat === 'html' || value.bodyFormat === 'text',
    'invalid-format',
  );
  requireSource(
    BODY_STATES.some((s) => s === value.bodyStatus),
    'invalid-body-state',
  );
  requireSource(!('bodyMd' in value), 'clean-body-bypass');
  for (const field of ['preview', 'deepLink', 'providerRevision']) if (field in value) text(value[field]);
}
