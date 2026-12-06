import { describe, expect, it } from 'vitest';
import { EMOJI_GROUPS, PICKER_EMOJI } from './emojiPickerData';
import { SLACK_EMOJI } from './sourceBody/slackEmojiData';

describe('emoji picker data', () => {
  it('gives 🎉 the Activities group and the keyword party', () => {
    const tada = PICKER_EMOJI.find((emoji) => emoji.char === '🎉');
    expect(tada).toBeDefined();
    expect(EMOJI_GROUPS.find((group) => group.id === tada?.group)?.label).toBe('Activities');
    expect(tada?.keywords).toContain('party');
    expect(tada?.name).toBe('party popper');
  });

  it('uses the same character as SLACK_EMOJI for every emoji that has a Slack name', () => {
    const chars = new Set(PICKER_EMOJI.map((emoji) => emoji.char));
    const missing = Object.entries(SLACK_EMOJI)
      .filter(([name]) => !/^skin-tone-[2-6]$/.test(name))
      .filter(([, char]) => !chars.has(char))
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it('has unique order values and only groups that EMOJI_GROUPS names', () => {
    const orders = PICKER_EMOJI.map((emoji) => emoji.order);
    expect(new Set(orders).size).toBe(orders.length);
    const groups = new Set(EMOJI_GROUPS.map((group) => group.id));
    expect(PICKER_EMOJI.every((emoji) => groups.has(emoji.group))).toBe(true);
    expect(EMOJI_GROUPS.map((group) => group.label)).not.toContain('Components');
  });
});
