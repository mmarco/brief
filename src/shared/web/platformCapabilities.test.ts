import { describe, expect, it } from 'vitest';
import { platformCapabilities } from './platformCapabilities';
import { SOURCE_DESCRIPTOR_KINDS } from './sourceDescriptors';
import { CARD_SOURCES, INSPECTION_SOURCES } from './sourceInspection';

describe('platform source capabilities', () => {
  it('offers all nine non-Apple sources on Windows, including Google Contacts cards', () => {
    expect(platformCapabilities('win32')).toEqual({
      sources: [
        'gmail',
        'google-calendar',
        'google-contacts',
        'google-drive',
        'whatsapp',
        'obsidian',
        'slack',
        'outlook-mail',
        'teams',
      ],
      nativeApple: false,
    });
  });
  it('retains all fourteen acquisition sources on Mac and stored readers on both platforms', () => {
    expect(platformCapabilities('darwin').nativeApple).toBe(true);
    expect(platformCapabilities('darwin').sources).toHaveLength(14);
    expect(SOURCE_DESCRIPTOR_KINDS).toHaveLength(14);
    expect([...CARD_SOURCES, ...INSPECTION_SOURCES]).toHaveLength(14);
    expect(CARD_SOURCES).toContain('apple-contacts');
    expect(INSPECTION_SOURCES).toContain('apple-mail');
    expect(INSPECTION_SOURCES).toContain('imessage');
  });
  it('returns an immutable serializable policy rather than mutable global state', () => {
    const policy = platformCapabilities('win32');
    expect(Object.isFrozen(policy)).toBe(true);
    expect(Object.isFrozen(policy.sources)).toBe(true);
    expect(JSON.parse(JSON.stringify(policy))).toEqual(policy);
  });
});
