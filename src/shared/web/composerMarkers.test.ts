import { describe, expect, it } from 'vitest';
import { insertMarkers } from './composerMarkers';
import { editSlackComposition } from './slackCompose';
import { editWhatsappMentions } from './whatsappCompose';

describe('insertMarkers', () => {
  it('wraps a selection', () => {
    expect(insertMarkers('see tonight', 4, 11, 'bold', 'whatsapp')).toEqual({ body: 'see *tonight*', caret: 13 });
    expect(insertMarkers('see tonight', 4, 11, 'strike', 'slack')).toEqual({ body: 'see ~tonight~', caret: 13 });
    expect(insertMarkers('see tonight', 4, 11, 'code', 'slack')).toEqual({ body: 'see `tonight`', caret: 13 });
  });

  it('places the caret between empty markers', () => {
    expect(insertMarkers('', 0, 0, 'italic', 'slack')).toEqual({ body: '__', caret: 1 });
    expect(insertMarkers('ab', 1, 1, 'block', 'slack')).toEqual({ body: 'a``````b', caret: 4 });
  });

  it('quotes every selected line', () => {
    expect(insertMarkers('a\nb', 0, 3, 'quote', 'slack')).toEqual({ body: '> a\n> b', caret: 7 });
    expect(insertMarkers('', 0, 0, 'quote', 'slack')).toEqual({ body: '> ', caret: 2 });
  });

  it('links the selection or a placeholder', () => {
    expect(insertMarkers('', 0, 0, 'link', 'slack')).toEqual({ body: 'https://', caret: 8 });
    expect(insertMarkers('go x.io', 3, 7, 'link', 'slack')).toEqual({ body: 'go x.io', caret: 7 });
  });

  it('uses fenced blocks for monospace', () => {
    expect(insertMarkers('x', 0, 1, 'block', 'whatsapp')).toEqual({ body: '```x```', caret: 7 });
  });

  it('refuses Slack-only marks in WhatsApp', () => {
    for (const mark of ['quote', 'code', 'link'] as const)
      expect(() => insertMarkers('x', 0, 1, mark, 'whatsapp')).toThrow(RangeError);
  });

  it('keeps mention spans on their names after markers are inserted', () => {
    const body = 'see tonight @Ana';
    const span = { start: 12, end: 16, label: 'Ana' };
    const { body: next } = insertMarkers(body, 4, 11, 'bold', 'whatsapp');
    const [whatsapp] = editWhatsappMentions(body, next, [{ ...span, jid: '1234@s.whatsapp.net' }]);
    expect(next.slice(whatsapp!.start, whatsapp!.end)).toBe('@Ana');
    const slackNext = insertMarkers(body, 4, 11, 'italic', 'slack').body;
    const slack = editSlackComposition(body, slackNext, { version: 1, mentions: [{ ...span, userId: 'U123' }] });
    const [moved] = slack!.mentions;
    expect(slackNext.slice(moved!.start, moved!.end)).toBe('@Ana');
    // A selection over the mention itself drops the span instead of leaving it on other text.
    const over = insertMarkers(body, 12, 16, 'bold', 'whatsapp').body;
    expect(editWhatsappMentions(body, over, [{ ...span, jid: '1234@s.whatsapp.net' }])).toEqual([]);
  });
});
