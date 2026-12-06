/** restructure-people-three-tabs task 10: where each message type and each differing source goes on the board. */
import { describe, expect, it } from 'vitest';
import type { AttentionPolicy } from '../../../../shared/web/attention';
import { messageTypeColumns, messageTypeDescription, sourceLevels } from './messageTypeBoard';

const policy = (overrides: AttentionPolicy['messages'][number]['overrides'] = {}): AttentionPolicy => ({
  revision: 1,
  messages: [
    { type: 'direct', level: 'always', overrides: {} },
    { type: 'mentions', level: 'always', overrides: {} },
    { type: 'replies', level: 'priorities', overrides: {} },
    { type: 'group', level: 'priorities', overrides: {} },
    { type: 'cc', level: 'never', overrides: {} },
    { type: 'broadcasts', level: 'never', overrides },
  ],
});

describe('messageTypeColumns', () => {
  it('puts the six types in the column of their All-sources level', () => {
    const columns = messageTypeColumns(policy());
    expect(columns.always.cards.map((rule) => rule.type)).toEqual(['direct', 'mentions']);
    expect(columns.priorities.cards.map((rule) => rule.type)).toEqual(['replies', 'group']);
    expect(columns.never.cards.map((rule) => rule.type)).toEqual(['cc', 'broadcasts']);
    expect(Object.values(columns).every((column) => column.sources.length === 0)).toBe(true);
  });

  it('lists a source under the level it differs to, and not one that equals the type level', () => {
    const columns = messageTypeColumns(policy({ slack: 'priorities', gmail: 'never' }));
    expect(columns.priorities.sources).toEqual([{ type: 'broadcasts', source: 'slack', level: 'priorities' }]);
    expect(columns.never.sources).toEqual([]);
    expect(columns.never.cards.map((rule) => rule.type)).toEqual(['cc', 'broadcasts']);
  });
});

describe('sourceLevels', () => {
  it('lists only the sources that support the type, with the level each one has', () => {
    const rule = policy({ slack: 'priorities' }).messages[5]!;
    const levels = sourceLevels(rule);
    expect(levels.find((entry) => entry.source === 'slack')).toEqual({
      source: 'slack',
      level: 'priorities',
      differs: true,
    });
    expect(levels.find((entry) => entry.source === 'gmail')).toEqual({
      source: 'gmail',
      level: 'never',
      differs: false,
    });
    // Mentions are a Slack fact: mail is never offered for it.
    expect(sourceLevels(policy().messages[1]!).map((entry) => entry.source)).not.toContain('gmail');
  });
});

describe('messageTypeDescription', () => {
  it('describes each type in one short line', () => {
    for (const rule of policy().messages) expect(messageTypeDescription(rule.type).length).toBeGreaterThan(10);
    expect(messageTypeDescription('cc')).toContain('Cc');
  });
});
