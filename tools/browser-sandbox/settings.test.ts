import { expect, it, vi } from 'vitest';
import { createRuntime } from './runtime';
import { sourceSettings } from './settings';
import { createWorkspace } from './workspace';
import { priorityActions } from './priorities';

it('simulates denial, retry, retention and removal for only the chosen account', async () => {
  const rt = createRuntime(null, '/', vi.fn()),
    ws = createWorkspace(),
    api = sourceSettings(ws, rt);
  const [first, other] = ws.accounts.filter((a) => a.source === 'gmail');
  rt.write('denyNextConnection', true);
  expect(
    (await api.connectConnector!('gmail', { accountKey: first!.id })).accounts?.find((a) => a.id === first!.id)?.state,
  ).toBe('permission-denied');
  expect(
    (await api.connectConnector!('gmail', { accountKey: first!.id })).accounts?.find((a) => a.id === first!.id)?.state,
  ).toBe('connected');
  await api.disconnectConnector!('gmail', { accountId: first!.id, retention: 'keep' });
  expect(rt.read('removedAccountIds', [])).toEqual([]);
  await api.deleteSourceData!('gmail', { accountId: first!.id });
  expect(rt.read('removedAccountIds', [])).toContain(first!.id);
  expect(rt.read('removedAccountIds', [])).not.toContain(other!.id);
});
it('saves priority edits, focus and position', async () => {
  const api = priorityActions(createRuntime(null, '/', vi.fn()));
  const result = await api.addPriority!({ text: 'Renew the pilot', quadrant: 2 });
  if (!result.ok) throw Error('add failed');
  const id = result.priority.id;
  await api.movePriority!({ id, to: { quadrant: 1, index: 0 } });
  await api.setPriorityToday!({ id, marked: true });
  const row = (await api.listPriorities!()).priorities.find((p) => p.id === id);
  expect(row).toMatchObject({ quadrant: 1, rank: 0, text: 'Renew the pilot' });
  expect(row?.todayMarkedAt).toBeTruthy();
});

it('starts with Slack history off and saves both choices across sandbox reads', async () => {
  const runtime = createRuntime(null, '/', vi.fn());
  const api = priorityActions(runtime);
  expect(await api.getPriorityContextSettings!()).toEqual({
    historyEnabled: false,
    includeSentReplies: false,
    modeRevision: 0,
  });
  await api.setPriorityContextSettings!({ includeSentReplies: true });
  await api.setPriorityContextSettings!({ historyEnabled: true });
  expect(await priorityActions(runtime).getPriorityContextSettings!()).toEqual({
    historyEnabled: true,
    includeSentReplies: true,
    modeRevision: 1,
  });
});
