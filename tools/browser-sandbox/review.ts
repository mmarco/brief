import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type { ContactSummary } from '../../src/shared/web/types';
import { contactPolicy } from './contactPolicy';
import type { AttentionLevel, AttentionPolicy } from '../../src/shared/web/attention';
import { MESSAGE_ATTENTION_DEFAULTS, MESSAGE_ATTENTION_TYPES, attentionOfLevel } from '../../src/shared/web/attention';
import type {
  GroupSuggestionDetail,
  GroupSuggestionDraftMember,
  GroupSuggestionReceipt,
} from '../../src/shared/web/contactGroupSuggestions';
import type { PeopleReviewItem } from '../../src/shared/web/peopleReview';
import { visibleRecords } from './records';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';

export function reviewHandlers(ws: SandboxWorkspace, rt: SandboxRuntime, base: PreviewHandlers): PreviewHandlers {
  const uid = 'sandbox-contact-unknown',
    groupId = 'sandbox-group-suggestion-pricing';
  const identity = { kind: 'phone' as const, value: '+14155550142' };
  const profiles = () => rt.read<Record<string, Partial<ContactSummary>>>('contact-profiles', {});
  const secondId = 'sandbox-contact-mia-new';
  const evidence = (id = uid) =>
    visibleRecords(ws, rt)
      .filter((r) => r.id === (id === secondId ? 'sandbox-mia-new-number-imessage' : 'sandbox-unknown-imessage'))
      .map((r) => ({
        source: r.source,
        accountId: r.accountId!,
        accountLabel: 'Messages',
        recordId: r.id,
        revision: 1,
        observedAt: r.timestamp ?? ws.now,
      }));
  const revision = () => rt.read('reviewRevision', 'sandbox-review-1');
  const names = () => {
    const facts = evidence();
    return facts.length && !rt.read('nameDismissed', false)
      ? [{ id: 'name-courier', name: 'Jordan Lee', identity, evidence: facts }]
      : [];
  };
  function samePerson(): Extract<PeopleReviewItem, { kind: 'same-person' }> | null {
    const sender = ws.contacts.find((c) => c.id === secondId),
      target = ws.contacts.find((c) => c.id === 'sandbox-contact-mia');
    const records = evidence(secondId);
    if (
      !sender ||
      !target ||
      !records.length ||
      rt.read('dismissed:' + secondId, false) ||
      profiles()[secondId]?.nameKnown ||
      rt.read<string[]>('deleted-contact-ids', []).some((id) => id === secondId || id === target.id)
    )
      return null;
    const identity = { kind: 'phone' as const, value: '+14155550144' };
    return {
      kind: 'same-person',
      contactId: sender.id,
      identity,
      identifier: sender.displayName,
      revision: revision(),
      suggestion: { id: 'name-mia', name: target.displayName, identity, evidence: records },
      target: { contactId: target.id, displayName: target.displayName },
    };
  }
  const levels = () => rt.read<Record<string, AttentionLevel>>('contactAttention', {});
  const policy = (): AttentionPolicy =>
    rt.read('attentionPolicy', {
      revision: 1,
      messages: MESSAGE_ATTENTION_TYPES.map((type) => ({
        type,
        level: MESSAGE_ATTENTION_DEFAULTS[type],
        overrides: {},
      })),
    });
  const attention = (id: string) => contactPolicy(ws, rt, id);
  const member = (c: ContactSummary, origin: GroupSuggestionDraftMember['origin']): GroupSuggestionDraftMember => ({
    contactId: c.id,
    displayName: c.displayName,
    status: c.status ?? 'known',
    origin,
    available: true,
  });
  function group(): GroupSuggestionDetail {
    const records = visibleRecords(ws, rt).filter((r) =>
      ['sandbox-pricing-anna-slack', 'sandbox-pricing-anna-email'].includes(r.id),
    );
    const ids = ['sandbox-contact-anna', 'sandbox-contact-mia', 'sandbox-contact-nora'];
    const members = ws.contacts.filter((c) => ids.includes(c.id)).map((c) => member(c, 'suggested'));
    const saved = rt.read<GroupSuggestionDetail>('suggestion', {
      id: groupId,
      name: 'Q3 pricing council',
      memberCount: members.length,
      state: 'pending',
      reason: 'They are preparing the pricing decision and its finance review.',
      evidenceAvailable: true,
      previousInstructions: false,
      revision: 1,
      createdAt: ws.now,
      evidence: [],
      coverage: {
        windowDays: 90,
        windowFrom: ws.now - 90 * 86400000,
        windowTo: ws.now,
        eligibleConversations: 2,
        selectedConversations: 2,
        selectedRecords: 2,
        omittedRecords: 0,
        truncatedRecords: 0,
        textCodePoints: 250,
        textLimited: false,
        candidateContacts: 3,
        omittedCandidates: 0,
        importingAccounts: 0,
        partial: false,
      },
      draft: { name: 'Q3 pricing council', level: 'usual', revision: 1, members },
      contactsRevision: 'pricing-1',
      acceptedGroupId: null,
    });
    saved.evidence = records.map((r) => ({
      recordId: r.id,
      source: r.source as 'gmail' | 'slack',
      accountLabel: ws.accounts.find((a) => a.id === r.accountId)!.label,
      date: r.timestamp,
      title: r.title,
      available: true,
    }));
    saved.evidenceAvailable = !!records.length;
    if (!records.length) saved.reason = null;
    return saved;
  }
  const groupReview = (): PeopleReviewItem => {
    const g = group();
    return { kind: 'suggested-group', suggestionId: g.id, name: g.draft.name, memberCount: g.draft.members.length };
  };
  const known = () => profiles()[uid]?.nameKnown || rt.read<string[]>('deleted-contact-ids', []).includes(uid);
  const checkRevision = (expect: string) => {
    if (expect !== revision()) throw Error('The Contact changed. Open the review again.');
  };
  return {
    contactNameReviewRevision: revision,
    contactNameSuggestions: (id) =>
      id === secondId && samePerson() ? [samePerson()!.suggestion] : id === uid && !known() ? names() : [],
    contactNameSuggestionEvidence: (id, k) =>
      (id === uid && k === 'name-courier') || (id === secondId && k === 'name-mia') ? evidence(id) : [],
    approveContactName: (req) => {
      checkRevision(req.expectedRevision);
      const all = profiles(),
        receiptId = crypto.randomUUID();
      rt.write('undoName:' + receiptId, { id: req.contactId, old: all[req.contactId] ?? null, levels: levels() });
      all[req.contactId] = { ...all[req.contactId], nameKnown: true, status: 'known', displayName: req.name };
      rt.write('contact-profiles', all);
      if (req.attention) rt.write('contactAttention', { ...levels(), [req.contactId]: req.attention });
      rt.write('reviewRevision', receiptId);
      return { contactId: req.contactId, receiptId };
    },
    dismissContactNameSuggestion: (_id, _k, rev) => {
      checkRevision(rev);
      rt.write(_id === uid ? 'nameDismissed' : 'dismissed:' + _id, true);
      rt.write('reviewRevision', crypto.randomUUID());
    },
    undoContactNameReview: (id) => {
      const saved = rt.read<{
        id: string;
        old: Partial<ContactSummary> | null;
        levels: Record<string, AttentionLevel>;
      } | null>('undoName:' + id, null);
      if (!saved || revision() !== id) throw Error('Review changed');
      const all = profiles();
      if (saved.old) all[saved.id] = saved.old;
      else delete all[saved.id];
      rt.write('contact-profiles', all);
      rt.write('contactAttention', saved.levels);
      rt.write('reviewRevision', crypto.randomUUID());
    },
    previewContactNameLink: (fromId, targetId, idKey) => ({
      fromId,
      targetId,
      identity: idKey,
      expectedRevision: revision(),
      fromName: ws.contacts.find((c) => c.id === fromId)?.displayName ?? 'Contact',
      targetName: ws.contacts.find((c) => c.id === targetId)?.displayName ?? 'Contact',
      fromAttention: attention(fromId),
      targetAttention: attention(targetId),
      identityEvidence: evidence(fromId).map((r) => ({
        source: r.source,
        accountId: r.accountId,
        account: r.accountLabel,
        records: 1,
        cards: 0,
      })),
      identityEvidenceTruncated: false,
      explicitPolicyConflict: false,
    }),
    confirmContactNameLink: async (req) => {
      checkRevision(req.expectedRevision);
      if (req.identity.kind === 'card') throw Error('Choose a message identity');
      await base.attachIdentity!(req.targetId, req.identity.kind, req.identity.value, 'move', [req.fromId]);
      rt.write('contact-aliases', {
        ...rt.read<Record<string, string>>('contact-aliases', {}),
        [req.fromId]: req.targetId,
      });
      rt.write('deleted-contact-ids', [...rt.read<string[]>('deleted-contact-ids', []), req.fromId]);
      rt.write('reviewRevision', crypto.randomUUID());
      return { contactId: req.targetId, pending: true };
    },
    peopleReviewCounts: async () => {
      const c = await base.peopleReviewCounts!();
      const suggestedGroups = group().state === 'pending' ? 1 : 0;
      const matches = samePerson() ? 1 : 0;
      return { ...c, samePerson: matches, suggestedGroups, total: c.newSenders + matches + suggestedGroups };
    },
    listPeopleReview: async (req) => {
      if (req.section === 'same-person') {
        const item = samePerson();
        return { items: item ? [item] : [], nextCursor: null };
      }
      if (req.section === 'suggested-groups')
        return { items: group().state === 'pending' ? [groupReview()] : [], nextCursor: null };
      const p = await base.listPeopleReview!(req);
      return {
        ...p,
        items: p.items.map((i) =>
          i.kind === 'new-sender' ? { ...i, suggestion: names()[0] ?? null, revision: revision() } : i,
        ),
      };
    },
    peopleReviewItem: async (req) => {
      if (req.kind === 'suggestion' && req.id === groupId) return groupReview();
      if (req.kind === 'contact' && req.id === secondId) return samePerson();
      if (req.kind !== 'contact' || req.id !== uid) return null;
      const i = await base.peopleReviewItem!(req);
      return i?.kind === 'new-sender' ? { ...i, suggestion: names()[0] ?? null, revision: revision() } : i;
    },
    listContactGroupSuggestions: () => ({ items: group().state === 'pending' ? [group()] : [], nextCursor: null }),
    getContactGroupSuggestion: ({ suggestionId }) => (suggestionId === groupId ? group() : null),
    saveContactGroupSuggestionDraft: async (req) => {
      const g = group();
      if (g.id !== req.suggestionId || g.draft.revision !== req.expectedRevision || g.state !== 'pending')
        throw Error('Suggestion changed');
      const m = g.draft.members.filter((c) => !req.patch.remove?.includes(c.contactId));
      for (const c of await base.listContacts!())
        if (req.patch.add?.includes(c.id) && !m.some((x) => x.contactId === c.id)) m.push(member(c, 'added'));
      g.draft = {
        name: req.patch.name ?? g.draft.name,
        level: req.patch.level ?? g.draft.level,
        members: m,
        revision: g.draft.revision + 1,
      };
      g.memberCount = m.length;
      g.name = g.draft.name;
      rt.write('suggestion', g);
      return g.draft;
    },
    searchGroupMemberCandidates: async (req) => ({
      items: (await base.listContacts!())
        .filter(
          (c) =>
            c.displayName.toLowerCase().includes(req.query.toLowerCase()) &&
            !group().draft.members.some((m) => m.contactId === c.id),
        )
        .slice(0, req.limit ?? 50)
        .map((c) => ({
          contactId: c.id,
          displayName: c.displayName,
          status: c.status ?? 'known',
          kind: c.kind ?? 'person',
        })),
      nextCursor: null,
    }),
    acceptContactGroupSuggestion: async (req) => {
      const prior = rt.read<GroupSuggestionReceipt | null>('receipt:' + req.requestId, null);
      if (prior) return prior;
      const g = group();
      if (
        g.id !== req.suggestionId ||
        g.revision !== req.expectedSuggestionRevision ||
        g.draft.revision !== req.expectedDraftRevision ||
        g.contactsRevision !== req.expectedContactsRevision ||
        g.state !== 'pending'
      )
        throw Error('Suggestion changed');
      const newGroup = await base.createContactGroup!(g.draft.name, g.draft.level);
      for (const m of g.draft.members) await base.addContactToGroup!(newGroup.id, m.contactId);
      rt.write('suggestion', { ...g, state: 'accepted', acceptedGroupId: newGroup.id });
      return rt.write('receipt:' + req.requestId, {
        requestId: req.requestId,
        suggestionId: g.id,
        groupId: newGroup.id,
        groupName: newGroup.name,
        memberCount: g.draft.members.length,
        level: g.draft.level,
      });
    },
    dismissContactGroupSuggestion: (req) => {
      const g = group();
      if (g.id !== req.suggestionId || g.revision !== req.expectedRevision) throw Error('Suggestion changed');
      rt.write('suggestion', { ...g, state: 'dismissed' });
    },
    getContactGroupSuggestionStatus: async () => {
      const s = await base.getGroupSuggestionSettings!();
      return {
        enabled: s.enabled,
        backend: s.backend,
        modelId: s.modelId,
        readiness: s.enabled ? 'ready' : 'off',
        run: 'idle',
        failure: null,
        paused: false,
        lastRunAt: rt.read<number | null>('suggestionLastRun', null),
        nextRunAt: null,
        coverage: group().coverage,
      };
    },
    retryContactGroupSuggestions: () => {
      rt.write('suggestionLastRun', Date.now());
      rt.notify('Reviewed the fixture conversations.');
      return { started: true };
    },
    attentionPolicy: policy,
    setMessageAttention: (type, source, level) => {
      const p = policy(),
        r = p.messages.find((m) => m.type === type)!;
      if (source === 'all') r.level = level ?? MESSAGE_ATTENTION_DEFAULTS[type];
      else if (level) r.overrides[source] = level;
      else delete r.overrides[source];
      rt.write('attentionPolicy', { ...p, revision: p.revision + 1 });
    },
    setContactAttention: (contactId, level) => {
      const all = levels();
      if (level) all[contactId] = level;
      else delete all[contactId];
      rt.write('contactAttention', all);
      return { contactId };
    },
    contactAttentionSources: (id) => {
      const a = attention(id);
      return {
        contactId: id,
        level: a.level,
        afterReset: a.inherited.level,
        rows: [
          ...(a.explicit ? [{ level: a.level, source: a.source, decides: true }] : []),
          { ...a.inherited, decides: !a.explicit },
        ],
        rule: a.explicit ? 'personal' : null,
      };
    },
    attentionGroups: async () => {
      const view = await base.listContactGroups!({});
      return {
        view,
        rows: view.groups.map((g) => ({
          id: g.id,
          name: g.name,
          level: attentionOfLevel(g.level),
          count: g.memberCount,
          exceptions: 0,
        })),
        nextCursor: null,
      };
    },
    setContactLevelDefaults: async (patch) => {
      const baseView = await base.listContactGroups!({});
      rt.write('contact-defaults', { ...baseView.defaults, ...patch });
    },
  };
}
