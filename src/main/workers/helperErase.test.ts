/**
 * erase-helper-cached-records: the backfill worker's side of Delete from Brief's helper erase. It checks the target
 * still names the account's current store, refuses a WhatsApp message whose own Brief send is unsettled, and asks the
 * helper to erase it (a fake helper here; the pinned helpers' contract tests prove the store side).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import {
  acceptRecordDeletion,
  helperEraseTarget,
  previewRecordDeletion,
  runRecordPurgePages,
} from '../../db/source/sourceRecordPurge';
import { eraseSlackMessage, eraseWhatsappMessage, type SlackEraseWork, type WhatsappEraseWork } from './helperErase';

const NOW = 1_800_000_000_000;
let fx: RetentionFixture | undefined;
afterEach(() => {
  fx?.close();
  fx = undefined;
});

function whatsappWork(): WhatsappEraseWork {
  fx = createRetentionFixture('whatsapp', { now: () => NOW });
  fx.db
    .prepare(
      "INSERT INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,link_state,created_at) VALUES('store-1',?,'e1','1@s.whatsapp.net','linked',?)",
    )
    .run(fx.accountId, NOW);
  const ref = fx.deliver('m-1', 'erase me');
  const job = acceptRecordDeletion(fx.db, previewRecordDeletion(fx.db, ref.recordId)!, NOW);
  runRecordPurgePages(fx.db, job.id);
  const target = helperEraseTarget(fx.db, job.id);
  if (target?.source !== 'whatsapp') throw new Error('no target');
  return {
    target,
    context: {
      accountId: fx.accountId,
      accountJid: '1@s.whatsapp.net',
      accountGeneration: 0,
      storeBinding: 'e1',
      storeDir: '/stores/store-1',
      binaryPath: '/bin/wacli',
      draftFileRoot: '/drafts',
    },
  };
}

describe('eraseWhatsappMessage', () => {
  it('asks the helper to erase the named message of the bound store', async () => {
    const work = whatsappWork();
    const eraseMessage = vi.fn(async () => ({ erased: true, checkpoint: 'truncated' as const }));
    expect(await eraseWhatsappMessage(fx!.db, work, { client: { eraseMessage } })).toEqual({ erased: true });
    expect(eraseMessage).toHaveBeenCalledWith(
      {
        protocolVersion: 1,
        accountJid: '1@s.whatsapp.net',
        storeBinding: 'e1',
        chatJid: '14155552671@s.whatsapp.net',
        messageId: 'm-1',
      },
      expect.anything(),
    );
  });

  it('refuses a context that no longer names the account’s current store', async () => {
    const work = whatsappWork();
    const eraseMessage = vi.fn();
    await expect(
      eraseWhatsappMessage(
        fx!.db,
        { ...work, context: { ...work.context, storeBinding: 'e2' } },
        { client: { eraseMessage } },
      ),
    ).rejects.toThrow('helper-erase-store-mismatch');
    await expect(
      eraseWhatsappMessage(
        fx!.db,
        { ...work, context: { ...work.context, storeDir: '/stores/other' } },
        { client: { eraseMessage } },
      ),
    ).rejects.toThrow('helper-erase-store-mismatch');
    expect(eraseMessage).not.toHaveBeenCalled();
  });

  it('waits while Brief’s own send of that message is unsettled', async () => {
    const work = whatsappWork();
    const db = fx!.db;
    db.prepare(
      `INSERT INTO whatsapp_send_batches(id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,target_jid,snapshot_json,created_at)
       VALUES('b1',?,'d1',1,'send','1@s.whatsapp.net',0,'e1','14155552671@s.whatsapp.net','{}',?)`,
    ).run(fx!.accountId, NOW);
    db.prepare(
      `INSERT INTO whatsapp_send_operations(id,batch_id,part_index,kind,request_digest,part_json,state,native_message_id,created_at,updated_at)
       VALUES('o1','b1',0,'text','x','{}','uncertain','m-1',?,?)`,
    ).run(NOW, NOW);
    const eraseMessage = vi.fn();
    await expect(eraseWhatsappMessage(db, work, { client: { eraseMessage } })).rejects.toThrow(
      'whatsapp-send-unsettled',
    );
    db.prepare("UPDATE whatsapp_send_operations SET state='sent' WHERE id='o1'").run();
    eraseMessage.mockResolvedValue({ erased: true, checkpoint: 'busy' });
    expect(await eraseWhatsappMessage(db, work, { client: { eraseMessage } })).toEqual({ erased: true });
  });
});

describe('eraseSlackMessage', () => {
  function slackWork(): SlackEraseWork {
    fx = createRetentionFixture('slack', { now: () => NOW });
    fx.db
      .prepare(
        `INSERT OR IGNORE INTO slack_accounts(account_id,store_id,store_epoch,team_id,user_id,team_name,team_url,window_days,created_at)
         VALUES(?,'slack-store-1','e1','T1','U1','Team','https://team.slack.com',30,?)`,
      )
      .run(fx.accountId, NOW);
    const ref = fx.deliver('s-1', 'erase me too');
    const job = acceptRecordDeletion(fx.db, previewRecordDeletion(fx.db, ref.recordId)!, NOW);
    runRecordPurgePages(fx.db, job.id);
    const target = helperEraseTarget(fx.db, job.id);
    if (target?.source !== 'slack') throw new Error('no target');
    return {
      target,
      context: { accountId: fx.accountId, storeDir: '/stores/slack-store-1', binaryPath: '/bin/slacrawl' },
    };
  }

  it('erases under the workspace’s helper turn and checks the store', async () => {
    const work = slackWork();
    const eraseMessage = vi.fn(async () => ({ erased: false, checkpoint: 'busy' as const }));
    expect(await eraseSlackMessage(fx!.db, work, { client: { eraseMessage } })).toEqual({ erased: false });
    expect(eraseMessage).toHaveBeenCalledWith(
      { teamId: work.target.teamId, conversationId: work.target.conversationId, ts: work.target.ts },
      expect.anything(),
    );
    await expect(
      eraseSlackMessage(
        fx!.db,
        { ...work, context: { ...work.context, storeDir: '/stores/x' } },
        { client: { eraseMessage } },
      ),
    ).rejects.toThrow('helper-erase-store-mismatch');
  });
});
