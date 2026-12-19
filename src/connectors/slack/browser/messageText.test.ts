import { it, expect } from 'vitest';
import { slackMessageShape } from './shapes';
import { slackMessageRow } from './workspaceSource';
const row = (data: object) =>
  slackMessageRow('T1', 'C1', slackMessageShape.parse({ ts: '1700000300.000000', user: 'U1', ...data }), 'U2');
// Value: protects=structured Slack messages; fails_when=blocks omitted; why_new=no top-level text; seam=API row
it('uses section fields, nested rich text and attachment fallback without duplicating text', () => {
  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: 'Hello' }, fields: [{ type: 'plain_text', text: 'World' }] },
    {
      type: 'rich_text',
      elements: [
        {
          type: 'rich_text_section',
          elements: [
            { type: 'user', user_id: 'U2' },
            { type: 'text', text: ' yes' },
          ],
        },
      ],
    },
    { type: 'actions', elements: [] },
  ];
  expect(row({ blocks })).toMatchObject({ text: 'Hello\nWorld\n<@U2> yes', mentions_self: 1 });
  expect(row({ blocks, text: 'Original' }).text).toBe('Original');
  expect(row({ attachments: [{ fallback: 'Fallback' }] }).text).toBe('Fallback');
  expect(row({ blocks: [{ type: 'unknown' }] }).incomplete).toBe(true);
});

// Value: protects=explicit deletion; fails_when=missing text clears a body; why_new=omitted field; seam=browser
it('distinguishes an omitted field from an explicit empty message', () => {
  expect(row({}).incomplete).toBe(true);
  expect(row({ text: '' }).incomplete).toBeFalsy();
  expect(row({ subtype: 'huddle_thread' }).incomplete).toBeFalsy();
});
