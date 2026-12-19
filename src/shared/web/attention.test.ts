import { describe, expect, it } from 'vitest';
import { CONTACT_LEVELS, LEVEL_LABEL } from './contactManagement';
import { INBOX_FEED_SOURCES } from './sourceInspection';
import type { LevelSource } from './contactManagement';
import {
  ATTENTION_LABELS,
  ATTENTION_LEVELS,
  MESSAGE_ATTENTION_LABELS,
  MESSAGE_ATTENTION_TYPES,
  attentionSection,
  attentionOfLevel,
  attentionSourceLabel,
  decidingReason,
  levelOfAttention,
  supportsMessageAttention,
  type AttentionLevel,
  type AttentionReason,
  type MessageAttentionType,
} from './attention';

describe('one attention vocabulary', () => {
  it('names the middle level By priority in both label owners (restructure-people-three-tabs D10)', () => {
    expect(ATTENTION_LABELS.priorities).toBe('By priority');
    expect(LEVEL_LABEL.usual).toBe(ATTENTION_LABELS.priorities);
  });
  it('preserves every legacy choice through a round trip', () => {
    for (const level of CONTACT_LEVELS) expect(levelOfAttention(attentionOfLevel(level))).toBe(level);
    for (const value of ATTENTION_LEVELS) expect(attentionOfLevel(levelOfAttention(value))).toBe(value);
  });
  it('applies Never after effective settings resolve, regardless of order', () => {
    const waiting = { incoming: true, answered: false, done: false, priorityMatch: false };
    expect(attentionSection({ ...waiting, levels: ['always', 'never'] })).toBe('muted');
    expect(attentionSection({ ...waiting, levels: ['never', 'always'] })).toBe('muted');
    expect(attentionSection({ ...waiting, levels: ['priorities', 'always'] })).toBe('attention');
    expect(attentionSection({ ...waiting, levels: ['priorities'] })).toBe('caught-up');
  });
  it('puts a featured message in Needs your attention only while it waits for the user', () => {
    const levels = ['priorities', 'always'] as const,
      priorityMatch = false;
    expect(attentionSection({ levels, incoming: true, answered: false, done: false, priorityMatch })).toBe('attention');
    // Answered, or the user's own message: the second section.
    expect(attentionSection({ levels, incoming: true, answered: true, done: false, priorityMatch })).toBe('caught-up');
    expect(attentionSection({ levels, incoming: false, answered: false, done: false, priorityMatch })).toBe(
      'caught-up',
    );
    // Done covers a message that would wait: it is in no section (add-inbox-priorities D6).
    expect(attentionSection({ levels, incoming: true, answered: false, done: true, priorityMatch })).toBe('done');
    // Done covers a message that would not wait: the second section.
    expect(attentionSection({ levels, incoming: true, answered: true, done: true, priorityMatch })).toBe('caught-up');
    // By priority alone never waits.
    expect(
      attentionSection({ levels: ['priorities'], incoming: true, answered: false, done: false, priorityMatch }),
    ).toBe('caught-up');
    expect(attentionSection({ levels: [], incoming: true, answered: false, done: false, priorityMatch })).toBe(
      'caught-up',
    );
    // Never wins over every turn fact.
    expect(attentionSection({ levels: ['never'], incoming: false, answered: true, done: true, priorityMatch })).toBe(
      'muted',
    );
  });
  it('makes a message wait by its priority match, which a reply does not clear (add-inbox-priorities D6)', () => {
    const replied = { levels: ['priorities'] as const, incoming: true, answered: true, done: false };
    expect(attentionSection({ ...replied, priorityMatch: true })).toBe('attention');
    expect(attentionSection({ ...replied, done: true, priorityMatch: true })).toBe('done');
    expect(attentionSection({ ...replied, priorityMatch: false })).toBe('caught-up');
    // A Never wins over a match, and a message of the user never waits.
    expect(attentionSection({ ...replied, levels: ['never'], priorityMatch: true })).toBe('muted');
    expect(attentionSection({ ...replied, incoming: false, priorityMatch: true })).toBe('caught-up');
  });
  it('offers only the source facts the app can actually classify', () => {
    // Outlook Mail reports every mail fact Gmail does (migration 072 admits its rules), and no mentions.
    const mail = ['gmail', 'apple-mail', 'outlook-mail'];
    // Teams takes no per-source message rule (migration 072's CHECK lists the other sources): its messages follow the
    // All sources rules (unify-teams-shared-surfaces 5.5).
    for (const source of INBOX_FEED_SOURCES.filter((s) => s !== 'teams')) {
      expect(supportsMessageAttention('direct', source)).toBe(true);
      expect(supportsMessageAttention('group', source)).toBe(true);
      expect(supportsMessageAttention('mentions', source)).toBe(source === 'slack');
      expect(supportsMessageAttention('replies', source)).toBe([...mail, 'slack'].includes(source));
      expect(supportsMessageAttention('cc', source)).toBe(mail.includes(source));
      expect(supportsMessageAttention('broadcasts', source)).toBe([...mail, 'slack'].includes(source));
    }
    for (const type of MESSAGE_ATTENTION_TYPES) {
      expect(supportsMessageAttention(type, 'outlook-mail')).toBe(supportsMessageAttention(type, 'gmail'));
      expect(supportsMessageAttention(type, 'teams')).toBe(false);
    }
    expect(MESSAGE_ATTENTION_TYPES).toHaveLength(6);
  });
});

describe('the deciding reason of a Prioritized row', () => {
  const sender = (level: AttentionLevel, source?: LevelSource): AttentionReason => ({
    type: 'sender',
    level,
    label: source ? attentionSourceLabel(source) : 'Shared sender',
    ...(source ? { source } : { shared: true as const }),
  });
  const conversation = (level: AttentionLevel, explicit = true): AttentionReason => ({
    type: 'conversation',
    level,
    label: level === 'never' ? 'Muted conversation' : 'Conversation setting',
    explicit,
  });
  const star: AttentionReason = { type: 'message-star', level: 'always', label: 'Starred message' };
  const type = (t: MessageAttentionType, level: AttentionLevel): AttentionReason => ({
    type: t,
    level,
    label: MESSAGE_ATTENTION_LABELS[t],
  });
  const favorites: LevelSource = { kind: 'favorites' };
  const personal: LevelSource = { kind: 'personal' };
  const team: LevelSource = { kind: 'group', groupId: 'g1', name: 'Team', rank: 1 };
  const turn = { answered: false, done: false };

  it('names a starred conversation with no rule as a star, after an explicit rule (fix round 1, I1)', () => {
    const starred = [sender('priorities', favorites), conversation('always', false)];
    expect(decidingReason({ bucket: 'attention', reasons: starred, ...turn })).toEqual({
      kind: 'star',
      reason: starred[1],
    });
    // An explicit rule decides before any star.
    const both = [star, conversation('always', true)];
    expect(decidingReason({ bucket: 'attention', reasons: both, ...turn }).kind).toBe('conversation-rule');
    // A source mute without a rule is still the conversation's Never.
    expect(decidingReason({ bucket: 'muted', reasons: [conversation('never', false)], ...turn }).kind).toBe(
      'conversation-rule',
    );
  });
  it('decides that a message that is not incoming does not wait (fix round 1, M3)', () => {
    const always = [sender('always', favorites)];
    const own = { bucket: 'caught-up' as const, reasons: always, answered: false, done: false, incoming: false };
    expect(decidingReason(own)).toEqual({ kind: 'not-incoming' });
    // A reply and a Done mark still decide first.
    expect(decidingReason({ ...own, answered: true }).kind).toBe('replied');
    expect(decidingReason({ ...own, done: true }).kind).toBe('done');
    // An incoming message with only By priority.
    expect(decidingReason({ ...own, incoming: true, reasons: [sender('priorities', favorites)] }).kind).toBe(
      'priorities',
    );
  });
  it('decides by a Favorite sender (A Favorite)', () => {
    const reasons = [sender('always', favorites), type('group', 'priorities')];
    expect(decidingReason({ bucket: 'attention', reasons, ...turn })).toEqual({ kind: 'sender', reason: reasons[0] });
  });
  it('decides by the sender before a message type (Two Always facts)', () => {
    const reasons = [sender('always', personal), type('direct', 'always')];
    expect(decidingReason({ bucket: 'attention', reasons, ...turn }).kind).toBe('sender');
  });
  it('orders Always facts: conversation rule, star, sender, message type', () => {
    const all = [type('direct', 'always'), sender('always', favorites), star, conversation('always')];
    expect(decidingReason({ bucket: 'attention', reasons: all, ...turn }).kind).toBe('conversation-rule');
    expect(decidingReason({ bucket: 'attention', reasons: all.slice(0, 3), ...turn }).kind).toBe('star');
    expect(decidingReason({ bucket: 'attention', reasons: all.slice(0, 2), ...turn }).kind).toBe('sender');
    const priority = { type: 'priority', level: 'priorities', label: 'Plan', priorityId: 'p' } as const;
    expect(decidingReason({ bucket: 'attention', reasons: [type('direct', 'always'), priority], ...turn })).toEqual({
      kind: 'priority',
      reason: priority,
    });
  });
  it('decides why a featured message is Caught up', () => {
    const always = [sender('always', favorites)];
    expect(decidingReason({ bucket: 'caught-up', reasons: always, answered: true, done: true }).kind).toBe('replied');
    expect(decidingReason({ bucket: 'caught-up', reasons: always, answered: false, done: true }).kind).toBe('done');
    const based = [sender('priorities', favorites), type('group', 'priorities')];
    expect(decidingReason({ bucket: 'caught-up', reasons: based, ...turn }).kind).toBe('priorities');
  });
  it('decides by the priority path when the Always path does not apply (add-inbox-priorities D6)', () => {
    const first: AttentionReason = { type: 'priority', level: 'priorities', label: 'Launch', priorityId: 'p1' };
    const second: AttentionReason = { type: 'priority', level: 'priorities', label: 'Hiring', priorityId: 'p2' };
    const byPriority = [sender('priorities', favorites), first, second];
    expect(decidingReason({ bucket: 'attention', reasons: byPriority, ...turn })).toEqual({
      kind: 'priority',
      reason: first,
    });
    // An Always fact decides first while no reply clears it; after a reply only the match makes it wait.
    const always = [sender('always', favorites), first];
    expect(decidingReason({ bucket: 'attention', reasons: always, ...turn }).kind).toBe('sender');
    expect(decidingReason({ bucket: 'attention', reasons: always, answered: true, done: false })).toEqual({
      kind: 'priority',
      reason: first,
    });
    // A done message that would wait names the Done mark.
    expect(decidingReason({ bucket: 'done', reasons: always, answered: false, done: true })).toEqual({ kind: 'done' });
    // A Never still names the Never fact, never the match.
    expect(decidingReason({ bucket: 'muted', reasons: [sender('never', team), first], ...turn }).kind).toBe('sender');
  });
  it('decides the Never rule that mutes a row: conversation, sender, message type', () => {
    const all = [type('cc', 'never'), sender('never', team), conversation('never')];
    expect(decidingReason({ bucket: 'muted', reasons: all, ...turn })).toEqual({
      kind: 'conversation-rule',
      reason: all[2],
    });
    expect(decidingReason({ bucket: 'muted', reasons: all.slice(0, 2), ...turn }).kind).toBe('sender');
    // A Never veto wins over an answered or done turn.
    expect(decidingReason({ bucket: 'muted', reasons: all.slice(0, 1), answered: true, done: true }).kind).toBe(
      'message-type',
    );
  });
});
