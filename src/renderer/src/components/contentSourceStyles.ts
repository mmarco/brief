/**
 * The source name a search row shows on its second line (search-ask-together),
 * for search rows and Ask's Sources rail. One map; do not duplicate it. The
 * row's icon comes from SourceLogo and its date from lib/listDate.ts.
 */

import type { RowContentSource } from '../../../shared/web/types.js';
import {
  descriptorMapFor,
  DESCRIPTOR_CONTENT_KINDS,
  DESCRIPTOR_ROW_LABELS,
} from '../../../shared/web/sourceDescriptors.js';

export interface SourceStyle {
  label: string;
}

/** Legacy row kinds remain readable in saved Ask copies; current kinds come from descriptors. */
const LEGACY_SOURCE_STYLES = {
  outlook: { label: 'Outlook' },
  teams: { label: 'Teams' },
  notion: { label: 'Notion' },
  confluence: { label: 'Confluence' },
  dropbox: { label: 'Dropbox' },
  onedrive: { label: 'OneDrive' },
  'meeting-transcript': { label: 'Transcript' },
} satisfies Partial<Record<RowContentSource, SourceStyle>>;
export const SOURCE_STYLES = {
  ...descriptorMapFor(DESCRIPTOR_CONTENT_KINDS, (kind) => ({ label: DESCRIPTOR_ROW_LABELS[kind] })),
  ...LEGACY_SOURCE_STYLES,
} satisfies Record<RowContentSource | 'google-drive' | 'google-calendar', SourceStyle>;

/** A source this build does not know about stays named as unknown, never as a real source. */
export const UNKNOWN_SOURCE_STYLE: SourceStyle = { label: 'Unknown' };
