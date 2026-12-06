import { describe, expect, it } from 'vitest';
import { editSlackComposition, serializeSlackComposition, slackCompositionPreview } from './slackCompose';

const ana = { version: 1 as const, mentions: [{ start: 0, end: 4, userId: 'UANA', label: 'Ana' }] };

describe('explicit Slack composition', () => {
  it('serializes selected identities and escapes pasted notification tokens', () => {
    expect(serializeSlackComposition('@Ana <x> & <!here> <@UEVIL>', ana)).toBe(
      '<@UANA> &lt;x&gt; &amp; &lt;!here&gt; &lt;@UEVIL&gt;',
    );
    expect(serializeSlackComposition('@Ana', null)).toBe('@Ana');
  });
  it('leaves mention-looking text in code literal and preserves Slack formatting', () => {
    const body = '`@Ana` *bold* _italic_ ~strike~\n> quote\n```\n<!channel>\n```';
    expect(
      serializeSlackComposition(body, {
        version: 1,
        mentions: [{ start: 1, end: 5, userId: 'UANA', label: 'Ana' }],
      }),
    ).toBe('`@Ana` *bold* _italic_ ~strike~\n> quote\n```\n&lt;!channel&gt;\n```');
    expect(slackCompositionPreview('*bold* _italic_ ~strike~', null)).toBe('**bold** _italic_ ~~strike~~');
  });
  it('supports only safe explicit links without turning their labels into mentions', () => {
    expect(serializeSlackComposition('[docs](https://example.com/?a=1&b=2)', null)).toBe(
      '<https://example.com/?a=1&amp;b=2|docs>',
    );
    expect(serializeSlackComposition('[x](javascript:alert)', null)).toBe('[x](javascript:alert)');
    expect(slackCompositionPreview('<img src=x>', null)).not.toContain('<img');
  });
  it('counts Unicode code points, refuses emptiness and never truncates', () => {
    expect(serializeSlackComposition('😀'.repeat(40_000), null)).toHaveLength(80_000);
    expect(() => serializeSlackComposition('x'.repeat(40_001), null)).toThrow('slack-message-too-long');
    expect(() => serializeSlackComposition(' \n\t', null)).toThrow('slack-message-empty');
  });
  it('rejects overlapping, invalid, mismatched and surrogate-splitting spans', () => {
    expect(() =>
      serializeSlackComposition('@Ana', { version: 1, mentions: [...ana.mentions, ...ana.mentions] }),
    ).toThrow('invalid-slack-composition');
    expect(() => serializeSlackComposition('@Bob', ana)).toThrow('invalid-slack-composition');
    expect(() =>
      serializeSlackComposition('@Ana', { version: 1, mentions: [{ ...ana.mentions[0]!, userId: '../x' }] }),
    ).toThrow('invalid-slack-composition');
    expect(() =>
      serializeSlackComposition('😀@Ana', { version: 1, mentions: [{ ...ana.mentions[0]!, start: 1, end: 6 }] }),
    ).toThrow('invalid-slack-composition');
  });
  it('shifts untouched spans and invalidates intersecting edits without name resolution', () => {
    expect(editSlackComposition('@Ana hi', '😀 @Ana hi', ana)?.mentions).toEqual([
      { start: 3, end: 7, userId: 'UANA', label: 'Ana' },
    ]);
    expect(editSlackComposition('@Ana hi', '@Anna hi', ana)?.mentions).toEqual([]);
    expect(editSlackComposition('@Ana hi', '@Ana hello', ana)?.mentions).toEqual(ana.mentions);
    expect(editSlackComposition('@Ana', '@Ana', null)).toBeNull();
  });
  it('drops a selected identity when an equal unselected label may be the surviving text', () => {
    expect(editSlackComposition('@Ana @Ana', '@Ana', ana)?.mentions).toEqual([]);
  });
  it('escapes ordinary Markdown controls in the Slack preview', () => {
    expect(slackCompositionPreview('# Heading\n- item\n~~literal~~', null)).toBe(
      '\\# Heading\n\\- item\n\\~\\~literal\\~\\~',
    );
  });
});
