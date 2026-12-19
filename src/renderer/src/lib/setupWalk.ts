/**
 * First-run Setup's view model (self-contained-mac-install D6, first-run-setup spec): the checklist grouped by brand as
 * Settings groups it, which sources are already connected, and the connect walk in its fixed order. Pure, over the
 * connector status Settings already reads; it adds no state and starts nothing.
 */
import { platformCapabilities, type PlatformId } from '../../../shared/web/platformCapabilities';
import type { ConnectorState, SetupState } from '../../../shared/web/types.js';
import { SOURCE_BRANDS, type BrandId } from '../../../shared/web/sourceBrands.js';
import { SOURCE_DESCRIPTORS, type SourceKind } from '../../../shared/web/sourceDescriptors.js';
import { BROWSER_APPLE_SOURCES } from '../../../shared/web/browserSession.js';

/** What each source imports and what connecting it needs, one line each (first-run-setup "one checklist"). */
export const SETUP_SOURCE_LINES: Record<SourceKind, string> = {
  'apple-mail': 'Email in iCloud Mail. Needs an Apple Account sign-in in Chrome.',
  imessage: 'Messages and SMS on this Mac. Needs Full Disk Access.',
  'apple-notes': 'Notes in iCloud. Uses the same Apple Account sign-in.',
  'apple-calendar': 'Events in iCloud Calendar. Uses the same Apple Account sign-in.',
  'apple-contacts': 'Cards in iCloud Contacts. Uses the same Apple Account sign-in.',
  gmail: 'Email from a Google account. Needs a Google sign-in in Chrome.',
  'google-calendar': 'Events from a Google account. Uses the same Google sign-in.',
  'google-contacts': 'Saved Google contacts. Uses the same Google sign-in.',
  'google-drive': 'Names and details of Drive files, not their contents. Uses the same Google sign-in.',
  'outlook-mail': 'Email from a Microsoft account. Needs a Microsoft sign-in in Chrome.',
  teams: 'Chats and channels you choose in Microsoft Teams. Uses the same Microsoft work sign-in.',
  slack: 'Conversations you choose in a Slack workspace. Needs a Slack sign-in in Chrome.',
  whatsapp: 'Direct and group chats. Needs a code scanned with your phone in Chrome.',
  obsidian: 'Notes in an Obsidian vault. Needs you to choose the vault folder.',
};

/**
 * Sources whose import reads files only Full Disk Access opens. Only Messages reads this Mac; the Apple sources read
 * iCloud and need no macOS access.
 */
export const FULL_DISK_ACCESS_SOURCES: readonly SourceKind[] = ['imessage'];

/** Whether a source needs Full Disk Access (first-run-setup "Full Disk Access is guided"). */
export function needsFullDiskAccess(source: SourceKind): boolean {
  return FULL_DISK_ACCESS_SOURCES.includes(source);
}
/** Sources whose first import takes an import window (each brand hook's backfill days). */
export const WINDOW_SOURCES: readonly SourceKind[] = [
  'apple-mail',
  'imessage',
  'gmail',
  'outlook-mail',
  'slack',
  'whatsapp',
];

export interface SetupBrandGroup {
  id: BrandId;
  label: string;
  sources: SourceKind[];
}

/** Every source this Mac can read, grouped by brand in Settings' order. */
export function setupChecklist(platform: PlatformId): SetupBrandGroup[] {
  const readable = platformCapabilities(platform).sources;
  return SOURCE_BRANDS.map((brand) => ({
    id: brand.id,
    label: brand.label,
    sources: brand.apps.map((app) => app.source).filter((source) => readable.includes(source)),
  })).filter((group) => group.sources.length > 0);
}

const LIVE_ACCOUNT_STATES: ReadonlySet<string> = new Set(['connected', 'importing', 'interrupted']);

/** Whether a source is connected now: its row says so, or one of its accounts imports. */
export function sourceConnected(statuses: readonly ConnectorState[], source: SourceKind): boolean {
  const row = statuses.find((s) => s.id === source);
  if (!row) return false;
  return row.status === 'connected' || (row.accounts ?? []).some((a) => LIVE_ACCOUNT_STATES.has(a.state));
}

/**
 * One step of the connect walk. Every brand connects through its one add action (Add Google account connects Gmail,
 * Calendar, Contacts and Drive). The 4 Apple sources share 1 Apple Account step (D12). Messages connects on its own.
 */
export interface WalkUnit {
  key: string;
  brand: BrandId;
  sources: SourceKind[];
  /** The connector id Settings' Connect or add action starts. */
  connectId: SourceKind;
  label: string;
}

/**
 * The walk's fixed brand order (first-run-setup "Checked sources connect one at a time"): the browser sign-ins of
 * Google, Microsoft, Slack, WhatsApp and Apple 1 at a time, then Messages, then Obsidian.
 */
const WALK_ORDER: readonly BrandId[] = ['google', 'microsoft', 'slack', 'whatsapp', 'apple', 'obsidian'];
const BRAND_CONNECT: Record<Exclude<BrandId, 'apple'>, SourceKind> = {
  google: 'gmail',
  microsoft: 'outlook-mail',
  slack: 'slack',
  whatsapp: 'whatsapp',
  obsidian: 'obsidian',
};

const APPLE_ACCOUNT_SOURCES: readonly SourceKind[] = BROWSER_APPLE_SOURCES;

export function walkUnits(checked: readonly SourceKind[]): WalkUnit[] {
  const units: WalkUnit[] = [];
  for (const brandId of WALK_ORDER) {
    const brand = SOURCE_BRANDS.find((b) => b.id === brandId)!;
    const sources = brand.apps.map((app) => app.source).filter((source) => checked.includes(source));
    if (sources.length === 0) continue;
    if (brandId === 'apple') {
      const account = sources.filter((source) => APPLE_ACCOUNT_SOURCES.includes(source));
      if (account.length > 0)
        units.push({ key: 'apple', brand: brandId, sources: account, connectId: account[0]!, label: 'Apple Account' });
      if (sources.includes('imessage'))
        units.push({
          key: 'imessage',
          brand: brandId,
          sources: ['imessage'],
          connectId: 'imessage',
          label: SOURCE_DESCRIPTORS.imessage.displayName,
        });
    } else units.push({ key: brandId, brand: brandId, sources, connectId: BRAND_CONNECT[brandId], label: brand.label });
  }
  return units;
}

/** A walk step is done once any of its checked sources is connected, from Setup or from Settings. */
export function unitConnected(unit: WalkUnit, statuses: readonly ConnectorState[]): boolean {
  return unit.sources.some((source) => sourceConnected(statuses, source));
}

export type SetupStep = 'sources' | 'window' | 'access' | 'connect' | 'ask' | 'search';

/** The steps this Setup shows: the import window and macOS access only when a checked, unconnected source needs them. */
export function setupSteps(checked: readonly SourceKind[], statuses: readonly ConnectorState[]): SetupStep[] {
  const open = checked.filter((source) => !sourceConnected(statuses, source));
  return [
    'sources',
    ...(open.some((s) => WINDOW_SOURCES.includes(s)) ? (['window'] as const) : []),
    ...(open.some((s) => needsFullDiskAccess(s)) ? (['access'] as const) : []),
    'connect',
    'ask',
    'search',
  ];
}

/**
 * Where a reopened Setup resumes (first-run-setup "Relaunch mid-setup"): the first step still to do among choosing
 * sources, the import window and Full Disk Access, else the connect walk.
 */
export function resumeStep(setup: SetupState | null, fullDiskAccess: boolean): SetupStep {
  const checked = setup?.checked ?? [];
  if (checked.length === 0) return 'sources';
  if (setup?.importWindow == null && checked.some((s) => WINDOW_SOURCES.includes(s))) return 'window';
  if (!fullDiskAccess && checked.some((s) => needsFullDiskAccess(s))) return 'access';
  return 'connect';
}
