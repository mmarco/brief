import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { decodeInboxGroupCursor, encodeInboxGroupCursor } from '../_cursor';

it('rejects a modified grouped Inbox cursor before it can select another page', () => {
  const position = { timestamp: 1_710_000_000_000, micro: 314, key: '["slack","account","native","C1"]' };
  const cursor = encodeInboxGroupCursor('scope', 'generation', position);
  expect(decodeInboxGroupCursor(cursor, 'scope', 'generation')).toEqual(position);

  const parts = cursor.split('../index');
  const modifiedBody = Buffer.from(
    JSON.stringify({ ...position, v: 1, s: 'scope', g: 'generation', key: '["slack","account","native","C2"]' }),
  ).toString('base64url');
  expect(() => decodeInboxGroupCursor(`bi1.${modifiedBody}.${parts[2]}`, 'scope', 'generation')).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(() => decodeInboxGroupCursor(`${cursor}extra`, 'scope', 'generation')).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(() => decodeInboxGroupCursor('x'.repeat(262_145), 'scope', 'generation')).toThrow(
    'invalid-inbox-conversation-cursor',
  );
});

// add-inbox-priorities D7: the group rank leads the time position and Unread first's part.
it('carries the priority group rank before the time position, and refuses a rank that is not a whole number', () => {
  const position = { group: 2, timestamp: 1_710_000_000_000, micro: 0, key: 'k', phase: 'read' as const };
  const cursor = encodeInboxGroupCursor('scope', 'generation', position);
  expect(decodeInboxGroupCursor(cursor, 'scope', 'generation')).toEqual(position);
  const body = JSON.parse(Buffer.from(cursor.split('.')[1]!, 'base64url').toString('utf8')) as object;
  expect(Object.keys(body).slice(0, 5)).toEqual(['v', 's', 'g', 'group', 'timestamp']);
  for (const group of [-1, 1.5, '2']) {
    const forged = Buffer.from(JSON.stringify({ ...body, group })).toString('base64url');
    const sealed = `bi1.${forged}.${createHash('sha256').update(forged).digest('base64url').slice(0, 22)}`;
    expect(() => decodeInboxGroupCursor(sealed, 'scope', 'generation')).toThrow('invalid-inbox-conversation-cursor');
  }
});
