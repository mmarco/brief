import { expect, it } from 'vitest';
import type { ConversationAttentionInput } from '../../shared/web/attention';
import { attentionSection } from '../../shared/web/attention';
import { resolveConversationAttention } from './attentionConversationRules';
import { open } from '../index';
import { seedRecord } from '../rag/testing';
import { inboxConversationOfRecord } from './inboxConversations';
import { setConversationAttention, conversationAttentionOverride } from './attentionConversationRules';
import { listAttentionConversations, listAttentionConversationMembers } from './attentionConversationRules';
import { sourceAttentionFacts } from './attentionSourceFacts';
import { setMailStar } from './inboxMailStars';

/** The section of a message that would otherwise wait: incoming, not answered, not Done. */
const attentionBucket = (levels: Parameters<typeof attentionSection>[0]['levels']) =>
  attentionSection({ levels, incoming: true, answered: false, done: false, priorityMatch: false });

const input = (changes: Partial<ConversationAttentionInput> = {}): ConversationAttentionInput => ({
  source: 'slack',
  accountId: 'account',
  nativeTarget: 'channel',
  identityKind: 'native',
  override: null,
  sourceMute: false,
  sourceStar: false,
  localStar: false,
  capabilities: { messageStar: 'unsupported', conversationStar: 'known', mute: 'known' },
  nextChangeAt: null,
  ...changes,
});

it('inherits a source mute before either source or local conversation stars', () => {
  expect(
    resolveConversationAttention(input({ sourceMute: true, sourceStar: true, localStar: true }), 100),
  ).toMatchObject({ level: 'never', origin: 'source-mute', capability: 'known' });
});

it.each(['always', 'priorities', 'never'] as const)(
  'replaces only the conversation layer with explicit %s',
  (override) => {
    const conversation = resolveConversationAttention(input({ override, sourceMute: true, sourceStar: true }), 100);
    expect(conversation).toEqual({ level: override, origin: 'explicit', capability: 'known', nextChangeAt: null });
    expect(attentionBucket(['never', conversation.level!])).toBe('muted');
  },
);

it('inherits source stars and then local stars when there is no active known mute', () => {
  expect(resolveConversationAttention(input({ sourceStar: true }), 100)).toMatchObject({
    level: 'always',
    origin: 'source-star',
  });
  expect(resolveConversationAttention(input({ localStar: true }), 100)).toMatchObject({
    level: 'always',
    origin: 'local-star',
  });
});

it('does not treat an unknown or unsupported positive source fact as acquired evidence', () => {
  expect(
    resolveConversationAttention(
      input({
        sourceMute: true,
        sourceStar: true,
        capabilities: { messageStar: 'unsupported', conversationStar: 'unknown', mute: 'unknown' },
      }),
      100,
    ),
  ).toMatchObject({ level: null, origin: 'none', capability: 'unknown' });
  expect(
    resolveConversationAttention(
      input({
        sourceMute: true,
        sourceStar: true,
        capabilities: { messageStar: 'known', conversationStar: 'unsupported', mute: 'unsupported' },
      }),
      100,
    ),
  ).toMatchObject({ level: null, origin: 'none', capability: 'unsupported' });
});

it('expires a finite mute at its boundary and reports only a future change', () => {
  const facts = input({ sourceMute: true, sourceStar: true, nextChangeAt: 200 });
  expect(resolveConversationAttention(facts, 199)).toEqual({
    level: 'never',
    origin: 'source-mute',
    capability: 'known',
    nextChangeAt: 200,
  });
  expect(resolveConversationAttention(facts, 200)).toEqual({
    level: 'always',
    origin: 'source-star',
    capability: 'known',
    nextChangeAt: null,
  });
});

it('keeps a permanent mute active and preserves the final Never veto', () => {
  const conversation = resolveConversationAttention(input({ sourceMute: true }), 999999);
  expect(conversation).toMatchObject({ level: 'never', nextChangeAt: null });
  expect(attentionBucket(['always', conversation.level!])).toBe('muted');
  expect(attentionBucket(['never', 'always'])).toBe('muted');
  expect(attentionBucket(['priorities', 'always'])).toBe('attention');
});

it('persists only the exact account/native conversation override and reset', () => {
  const db = open(':memory:');
  try {
    const first = seedRecord(db, 'gmail', 'one');
    const other = seedRecord(db, 'gmail', 'two', { accountKey: 'other' });
    const ref = inboxConversationOfRecord(db, first.id)!;
    const otherRef = inboxConversationOfRecord(db, other.id)!;
    setConversationAttention(db, ref, 'always', 100);
    expect(conversationAttentionOverride(db, ref)).toBe('always');
    expect(conversationAttentionOverride(db, otherRef)).toBeNull();
    setConversationAttention(db, ref, null, 101);
    expect(conversationAttentionOverride(db, ref)).toBeNull();
  } finally {
    db.close();
  }
});

it('rejects wrong-source, missing and removing conversation targets before saving', () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'gmail', 'one');
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(() => setConversationAttention(db, { ...ref, source: 'apple-mail' }, 'always', 100)).toThrow();
    expect(() =>
      setConversationAttention(db, { ...ref, identity: { kind: 'native', id: 'missing' } }, 'always', 100),
    ).toThrow();
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(ref.accountId);
    expect(() => setConversationAttention(db, ref, 'always', 100)).toThrow();
    expect(db.prepare('SELECT count(*) n FROM attention_conversation_overrides').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// Value: protects=an Outlook Mail conversation takes conversation rules and stars as Gmail's does: its flag is the
// message star, its Brief star is the inbox_mail_stars row, and a rule on it saves; fails_when=Outlook falls into the
// chat arm (chat_favorites as its local star, no message star) or 072 still refuses its override; why_new=merge of
// improve-attention-rules into add-microsoft-outlook-mail; seam=none
it('reads Outlook flags and Brief stars as mail facts and saves an Outlook conversation rule', () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'outlook-mail', 'one', {
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.threadId = 'conv-1';
          p.flagged = true;
        }
      },
    });
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(ref).toEqual({
      source: 'outlook-mail',
      accountId: record.account_id,
      identity: { kind: 'native', id: 'conv-1' },
    });
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: true,
      capabilities: { messageStar: 'known', conversationStar: 'unsupported', mute: 'unsupported' },
      origins: ['outlook-mail'],
    });
    setMailStar(db, ref, true, 1);
    const row = () =>
      listAttentionConversations(db, { source: 'outlook-mail', accountId: record.account_id }, 100).rows[0];
    expect(row()?.attention).toMatchObject({ level: 'always', origin: 'local-star' });
    setConversationAttention(db, ref, 'never', 100);
    expect(conversationAttentionOverride(db, ref)).toBe('never');
    expect(row()?.attention).toMatchObject({ level: 'never', origin: 'explicit' });
  } finally {
    db.close();
  }
});

// Value: protects=Outlook's held rule in the rule manager: a conversation only in folders Brief does not hold (Deleted
// Items) is not listed, has no members page, takes no rule and reports no facts, as setMailStar refuses it; fails_when=
// the rule manager's reads omit `m.held=1` for Outlook; why_new=merge review M1; seam=none
it('leaves an Outlook conversation held only in Deleted Items out of the rule manager', () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'outlook-mail', 'binned', {
      folder: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.threadId = 'conv-binned';
          p.flagged = true;
        }
      },
    });
    const ref = {
      source: 'outlook-mail' as const,
      accountId: record.account_id,
      identity: { kind: 'native' as const, id: 'conv-binned' },
    };
    expect(listAttentionConversations(db, { source: 'outlook-mail', accountId: record.account_id }, 100).rows).toEqual(
      [],
    );
    expect(() => listAttentionConversationMembers(db, { conversation: ref })).toThrow('attention-conversation-missing');
    expect(() => setConversationAttention(db, ref, 'never', 100)).toThrow('attention-conversation-missing');
    expect(() => setMailStar(db, ref, true, 1)).toThrow();
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({ messageStar: null, origins: [] });
  } finally {
    db.close();
  }
});
