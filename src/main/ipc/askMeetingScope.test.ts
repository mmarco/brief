import { expect, it } from 'vitest';
import { meetingScopeForQuestion } from './askMeetingScope';

const zone = 'America/New_York';
const now = Date.parse('2026-03-09T12:00:00-04:00');
const scope = (text: string) => meetingScopeForQuestion(text, now, zone);
it('bounds an elapsed local period through the saved instant across DST', () => {
  expect(scope('What did we discuss over the last 3 days?')).toMatchObject({
    from: Date.parse('2026-03-06T00:00:00-05:00'),
    to: now,
    intent: 'past',
  });
  expect(scope('What was discussed yesterday?')).toMatchObject({
    from: Date.parse('2026-03-08T00:00:00-05:00'),
    to: Date.parse('2026-03-09T00:00:00-04:00'),
  });
});
it('distinguishes an ordinary month, a complete schedule, mixed and ambiguous requests', () => {
  expect(scope('What meetings do I have next month?')).toMatchObject({
    intent: 'upcoming',
    expand: false,
    from: Date.parse('2026-04-01T00:00:00-04:00'),
    to: Date.parse('2026-05-01T00:00:00-04:00'),
  });
  expect(scope('Show my full meeting schedule next month')).toMatchObject({ expand: true });
  expect(scope('List every project review next month')).toMatchObject({ expand: true });
  expect(scope('What happened yesterday and what is coming up?').intent).toBe('mixed');
  expect(scope('Tell me about the launch').intent).toBe('unresolved');
});

it('keeps retrospective scheduling language and multi-day retrospectives inside their elapsed period', () => {
  const yesterday = Date.parse('2026-03-08T00:00:00-05:00');
  expect(scope('What was scheduled for yesterday?')).toMatchObject({
    intent: 'past',
    from: yesterday,
    to: Date.parse('2026-03-09T00:00:00-04:00'),
  });
  for (const question of ['What happened since yesterday?', 'What did we discuss today and yesterday?']) {
    expect(scope(question)).toMatchObject({ intent: 'past', from: yesterday, to: now });
  }
});
