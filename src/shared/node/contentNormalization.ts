/** SQLite normalization: no SQL, filesystem, legacy upsert, or trusted clean-body input. */
import { toMarkdown, previewFromMarkdown } from './markdown';
import type { ContentBodyStatus } from '../web/types';
export const NORMALIZATION_VERSION = 2;
export interface NormalizationInput {
  body: string;
  bodyFormat: 'html' | 'text' | 'markdown';
  bodyStatus: ContentBodyStatus;
  title: string | null;
  preview?: string;
}
export interface NormalizedContent {
  body: string;
  title: string | null;
  preview: string;
  bodyStatus: ContentBodyStatus;
}
export function normalizeContent(input: NormalizationInput): NormalizedContent {
  const body = toMarkdown(input.body, { format: input.bodyFormat });
  const title = input.title === null ? null : toMarkdown(input.title, { format: 'text' });
  const existing = toMarkdown(input.preview ?? '', { format: 'text' }).trim();
  const preview = existing && existing !== (title ?? '').trim() ? existing : previewFromMarkdown(body) || existing;
  const bodyStatus =
    input.bodyStatus !== 'ok' || body.trim() ? input.bodyStatus : input.body.trim() ? 'partial' : 'source-empty';
  return { body, title, preview, bodyStatus };
}
