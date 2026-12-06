import { expect, it } from 'vitest';
import { verifiedSlackSendMessage } from './slackSendPublication';
const receipt = {
  teamId: 'TTEST',
  selfId: 'UME',
  conversationId: 'DTEST',
  threadTs: null,
  ts: '123.000001',
  clientMessageId: 'client',
};
it('publishes only complete provider data matching the durable native identity', () => {
  expect(verifiedSlackSendMessage(null, receipt)).toBeNull();
  expect(verifiedSlackSendMessage({ text: 'draft looking' }, receipt)).toBeNull();
  const raw = { type: 'message', user: 'UME', ts: '123.000001', text: 'provider text', client_msg_id: 'client' };
  expect(verifiedSlackSendMessage(raw, receipt)?.text).toBe('provider text');
  expect(verifiedSlackSendMessage({ ...raw, thread_ts: raw.ts }, receipt)?.thread_ts).toBeNull();
  for (const field of [
    { user: 'UOTHER' },
    { ts: '999.000001' },
    { thread_ts: '124.000001' },
    { client_msg_id: 'other' },
  ])
    expect(verifiedSlackSendMessage({ ...raw, ...field }, receipt)).toBeNull();
});
