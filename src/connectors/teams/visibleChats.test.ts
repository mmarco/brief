import { expect, it } from 'vitest';
import { visibleChats } from './visibleChats';

it('deduplicates visible chats and excludes unrelated items, channel IDs and ambiguous suffixes', () => {
  const direct = '19:a_b@unq.gbl.spaces';
  const meeting = '19:meeting_abc==@thread.v2';
  const group = '19:qwerty@thread.v2';
  const rows = [
    direct,
    meeting,
    group,
    direct,
    '48:notes',
    '19:channel@thread.tacv2',
    '19:bad@thread.v2/other',
    group + ' ' + meeting,
    null,
  ];
  expect(
    visibleChats(
      rows
        .map((value, i) => ({ type: i === 1 ? 'muted-chat' : 'chat', value: value ? 'private-prefix:' + value : null }))
        .concat([{ type: 'channel', value: '19:other@thread.v2' }]),
    ),
  ).toEqual({ ids: [direct, meeting, group, '48:notes'], unsupported: 4 });
});
it('makes no coverage claim for an empty or collapsed list', () => {
  expect(visibleChats([])).toEqual({ ids: [], unsupported: 0 });
});
