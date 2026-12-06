import { SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS, type SourceKind } from './sourceDescriptors';

export type PlatformId = 'darwin' | 'win32';
export interface PlatformCapabilities {
  readonly sources: readonly SourceKind[];
  readonly nativeApple: boolean;
}

const mac: PlatformCapabilities = Object.freeze({
  sources: Object.freeze([...SOURCE_DESCRIPTOR_KINDS]),
  nativeApple: true,
});
const windows: PlatformCapabilities = Object.freeze({
  sources: Object.freeze(SOURCE_DESCRIPTOR_KINDS.filter((source) => SOURCE_DESCRIPTORS[source].brand !== 'apple')),
  nativeApple: false,
});

/** Acquisition support only. Stored source kinds, readers and retained evidence stay complete. */
export function platformCapabilities(platform: PlatformId): PlatformCapabilities {
  return platform === 'darwin' ? mac : windows;
}
