import type { PriorityDefaults } from '../../src/shared/web/contactManagement';
import { LEVEL_MARKS } from '../../src/shared/web/contactManagement';
import { attentionOfLevel, type ContactAttention, type AttentionLevel } from '../../src/shared/web/attention';
import type { ContactSummary } from '../../src/shared/web/types';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';
export const contactDefaults: PriorityDefaults = {
  everyone: 'usual',
  services: 'quiet',
  favorites: 'forward',
  unknown: 'quiet',
};
export const groupMembers: Record<string, string[]> = {
  'sandbox-group-launch': [
    'sandbox-contact-anna',
    'sandbox-contact-dev',
    'sandbox-contact-mia',
    'sandbox-contact-leila',
    'sandbox-contact-theo',
  ],
  'sandbox-group-friends': ['sandbox-contact-sam'],
};
export function contactPolicy(ws: SandboxWorkspace, rt: SandboxRuntime, id: string): ContactAttention {
  const aliases = rt.read<Record<string, string>>('contact-aliases', {});
  id = aliases[id] ?? id;
  const held =
    ws.contacts.find((c) => c.id === id) ?? rt.read<ContactSummary[]>('created-contacts', []).find((c) => c.id === id);
  const c = { ...held, ...rt.read<Record<string, Partial<ContactSummary>>>('contact-profiles', {})[id] };
  const defaults = rt.read('contact-defaults', contactDefaults),
    membership = rt.read('contact-group-members', groupMembers);
  const group = rt
    .read('contact-groups', ws.groups)
    .filter((g) => membership[g.id]?.includes(id))
    .sort((a, b) => LEVEL_MARKS[b.level] - LEVEL_MARKS[a.level] || a.rank - b.rank)[0];
  function inherit(): ContactAttention['inherited'] {
    if (c.status === 'unknown') return { level: attentionOfLevel(defaults.unknown), source: { kind: 'unknown' } };
    if (c.favorite) return { level: attentionOfLevel(defaults.favorites), source: { kind: 'favorites' } };
    if (group)
      return {
        level: attentionOfLevel(group.level),
        source: { kind: 'group', groupId: group.id, name: group.name, rank: group.rank },
      };
    const kind = c.kind === 'service' ? 'services' : 'everyone';
    return { level: attentionOfLevel(defaults[kind]), source: { kind } };
  }
  const inherited = inherit(),
    explicit = rt.read<Record<string, AttentionLevel>>('contactAttention', {})[id];
  return {
    level: explicit ?? inherited.level,
    explicit: !!explicit,
    source: explicit ? { kind: 'personal' } : inherited.source,
    inherited,
  };
}
