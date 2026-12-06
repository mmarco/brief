import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/index';
import { getSourceRecord } from '../../../db/source/sourceRecords';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { chatRecordTarget } from '../../../db/chat/chatTargets';
import { getChatDraft } from '../../../db/chat/chatDrafts';
import { getImessageBatch } from '../../../db/imessage/imessageSendAttempts';
import { openInMessages, launchMessages } from './openInMessages';

vi.mock('../../../db/source/sourceRecords', () => ({ getSourceRecord: vi.fn() }));
vi.mock('../../../db/source/sourceAccounts', () => ({ getSourceConnection: vi.fn() }));
vi.mock('../../../db/chat/chatTargets', () => ({ chatRecordTarget: vi.fn() }));
vi.mock('../../../db/chat/chatDrafts', () => ({ getChatDraft: vi.fn() }));
vi.mock('../../../db/imessage/imessageSendAttempts', () => ({ getImessageBatch: vi.fn() }));

const db = {} as Db;
const record = { id: 'record', kind: 'imessage', state: 'live', account_id: 'account' };
describe('Messages native handoff', () => {
  it('allows manual inspection of a held batch after its origin draft is gone', async () => {
    vi.mocked(getImessageBatch).mockReturnValue({ id: 'batch', accountId: 'account' } as NonNullable<
      ReturnType<typeof getImessageBatch>
    >);
    const launch = vi.fn(async () => undefined);
    const action = { kind: 'batch' as const, accountId: 'account', batchId: 'batch' };
    expect(await openInMessages(db, action, { launch })).toMatchObject({
      state: 'opened-app',
      instruction: 'Check this conversation in Messages before deciding whether to send again.',
    });
    expect(launch).toHaveBeenCalledOnce();
    vi.mocked(getImessageBatch).mockReturnValue(null);
    await expect(openInMessages(db, action, { launch })).rejects.toThrow('imessage-handoff-unavailable');
  });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceRecord).mockReturnValue(record as ReturnType<typeof getSourceRecord>);
    vi.mocked(getSourceConnection).mockReturnValue({ phase: 'idle', generation: 1 } as ReturnType<
      typeof getSourceConnection
    >);
    vi.mocked(chatRecordTarget).mockReturnValue({
      messageId: 'record',
      parentId: null,
      conversation: { source: 'imessage', accountId: 'account', nativeConversationId: 'native-chat' },
    });
  });

  it('opens only the Messages app and never claims message selection', async () => {
    const launch = vi.fn(async () => undefined);
    const result = await openInMessages(db, { kind: 'reply', recordId: 'record' }, { launch });
    expect(launch).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledWith();
    expect(result).toEqual({
      state: 'opened-app',
      instruction: 'Choose this conversation and message in Messages to reply.',
    });
  });

  it.each(['gmail', 'whatsapp', 'slack'])('rejects a %s source record', async (kind) => {
    vi.mocked(getSourceRecord).mockReturnValue({ ...record, kind } as ReturnType<typeof getSourceRecord>);
    const launch = vi.fn(async () => undefined);
    await expect(openInMessages(db, { kind: 'reply', recordId: 'record' }, { launch })).rejects.toThrow(
      'imessage-handoff-unavailable',
    );
    expect(launch).not.toHaveBeenCalled();
  });

  it('rejects removed, deleting and unresolved records', async () => {
    const launch = vi.fn(async () => undefined);
    vi.mocked(getSourceConnection).mockReturnValue({ phase: 'deleting' } as ReturnType<typeof getSourceConnection>);
    await expect(openInMessages(db, { kind: 'reply', recordId: 'record' }, { launch })).rejects.toThrow();
    expect(launch).not.toHaveBeenCalled();
    vi.mocked(getSourceConnection).mockReturnValue({ phase: 'idle' } as ReturnType<typeof getSourceConnection>);
    vi.mocked(chatRecordTarget).mockReturnValue(null);
    await expect(openInMessages(db, { kind: 'reply', recordId: 'record' }, { launch })).rejects.toThrow();
    expect(launch).not.toHaveBeenCalled();
  });

  it('allows a legitimately retained record without reconnecting or changing drafts', async () => {
    vi.mocked(getSourceConnection).mockReturnValue({ phase: 'idle', enabled: 0 } as ReturnType<
      typeof getSourceConnection
    >);
    const launch = vi.fn(async () => undefined);
    await openInMessages(db, { kind: 'reply', recordId: 'record' }, { launch });
    expect(launch).toHaveBeenCalledOnce();
    expect(getChatDraft).not.toHaveBeenCalled();
  });

  it('binds group handoff to the saved draft revision', async () => {
    vi.mocked(getChatDraft).mockReturnValue({
      id: 'draft',
      source: 'imessage',
      accountId: 'account',
      revision: 4,
    } as NonNullable<ReturnType<typeof getChatDraft>>);
    const launch = vi.fn(async () => undefined);
    await expect(
      openInMessages(db, { kind: 'new-group', draftId: 'draft', revision: 3 }, { launch }),
    ).rejects.toThrow();
    expect(launch).not.toHaveBeenCalled();
    expect(await openInMessages(db, { kind: 'new-group', draftId: 'draft', revision: 4 }, { launch })).toEqual({
      state: 'opened-app',
      instruction: 'Create the group in Messages. Your Brief draft stays here.',
    });
  });

  it('reports launch failure without a successful handoff', async () => {
    await expect(
      openInMessages(
        db,
        { kind: 'reply', recordId: 'record' },
        {
          launch: async () => {
            throw new Error('native failure');
          },
        },
      ),
    ).rejects.toThrow('imessage-handoff-open-failed');
  });

  it('uses a fixed native bundle and no renderer URL or draft body', async () => {
    const run = vi.fn(async (_file: string, _args: string[]) => undefined);
    await launchMessages(run);
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith('/usr/bin/open', ['-b', 'com.apple.MobileSMS']);
  });
});
