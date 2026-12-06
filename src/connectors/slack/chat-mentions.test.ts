import { expect, it } from 'vitest';
import { slackBroadcastMask } from './chat-mentions';
it('recognizes only native broadcast tokens outside code, escaped text and link labels', () => {
  expect(slackBroadcastMask('<!channel> <!here> <!everyone>')).toBe(7);
  for (const text of [
    '@channel @here @everyone',
    '&lt;!channel&gt;',
    '`<!channel>`',
    '```\n<!here>\n```',
    '<https://example.com|<!everyone>>',
    '<!subteam^S1|@channel>',
    '<@U123>',
    '\\<!channel>',
  ])
    expect(slackBroadcastMask(text)).toBe(0);
  expect(slackBroadcastMask('`<!channel>` then <!here>')).toBe(2);
});
