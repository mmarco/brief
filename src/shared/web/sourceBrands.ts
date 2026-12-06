/**
 * The brands Settings is organised by (tighten-manuscript-design,
 * settings-brand-accounts): derived from the per-kind descriptors. Settings lists
 * the brands, each brand page lists its accounts, and each account lists the
 * apps Brief reads from it. tests/sourceRegistries.test.ts fails until a new
 * source kind is placed in exactly one brand.
 */

import { SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS, type SourceBrand, type SourceKind } from './sourceDescriptors';

/** Brand presentation order and labels are brand facts, not per-kind facts. */
const BRANDS = [
  { id: 'apple', label: 'Apple' },
  { id: 'google', label: 'Google' },
  { id: 'microsoft', label: 'Microsoft' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'obsidian', label: 'Obsidian' },
  { id: 'slack', label: 'Slack' },
] as const satisfies ReadonlyArray<{ id: SourceBrand; label: string }>;

export type BrandId = (typeof BRANDS)[number]['id'];
export type BrandSource = SourceKind;
export const BRAND_IDS: BrandId[] = BRANDS.map((brand) => brand.id);
export const SOURCE_BRANDS = BRANDS.map((brand) => ({
  ...brand,
  apps: SOURCE_DESCRIPTOR_KINDS.filter((source) => SOURCE_DESCRIPTORS[source].brand === brand.id)
    .sort((a, b) => SOURCE_DESCRIPTORS[a].brandPosition - SOURCE_DESCRIPTORS[b].brandPosition)
    .map((source) => ({ source, app: SOURCE_DESCRIPTORS[source].brandApp })),
}));
/**
 * Every source kind, renderer-safe (one-owner-for-sync-lanes): the `source` of
 * every app of every brand. The registry test pins it against `SOURCE_KINDS`.
 */
export const BRAND_SOURCES: readonly BrandSource[] = SOURCE_BRANDS.flatMap((brand) =>
  brand.apps.map((app) => app.source),
);

export function isBrandId(value: unknown): value is BrandId {
  return typeof value === 'string' && (BRAND_IDS as string[]).includes(value);
}

/** The brand a source kind belongs to, or null for a kind this build does not know. */
export function brandOfSource(source: string): BrandId | null {
  return SOURCE_BRANDS.find((brand) => brand.apps.some((app) => app.source === source))?.id ?? null;
}

/** What a source is called inside its brand ("Mail", "Calendar"), or the kind itself. */
export function appName(source: string): string {
  for (const brand of SOURCE_BRANDS) for (const app of brand.apps) if (app.source === source) return app.app;
  return source;
}
