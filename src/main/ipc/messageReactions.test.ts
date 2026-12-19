/**
 * The reaction request IPC (add-emoji-reactions-and-picker D2): one strict effect that takes a record ID, an emoji and
 * an action. Main resolves the account, checks the capability and the emoji, accepts the request in the journal and
 * hands it to the source's registered writer one time. Dismiss deletes a failed or not-confirmed request and sends
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { activateSlack } from '../../db/slack/slackAccounts';
import { reconcileSlackEmoji } from '../../db/slack/slackEmoji';
import {
  acceptReactionRequest,
  reactionRequest,
  settleReactionRequest,
  type ReactionRequestRow,
} from '../../db/reactions/reactionRequests';
import { REQUESTS, type RequestName } from '../../shared/web/ipc/contract';
import type { SlackReaction } from '../../source/contract';
import { IpcSenderError, registerAll, type Handlers } from './registry';
import { TEST_RENDERER } from './testing/registered';
import { createMessageReactionsIpc } from './messageReactions';
import { createReactionWriterRegistry, type ReactionWriter } from '../reactions/reactionWriters';
import { installOrdinaryLiveGuard, installTestLiveGuard } from '../testing/liveTestGuard';
import { liveTestGuardState } from '../liveTestGuard';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const e = {} as never;
const NOW = 1_800_000_000_000;
let serial = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;

function writer(source: 'slack' | 'whatsapp', over: Partial<ReactionWriter> = {}) {
  return {
    source,
    dispatch: vi.fn<(row: ReactionRequestRow) => void>(),
    canReact: () => ({ ok: true }) as const,
    ...over,
  };
}

function harness(writers: ReactionWriter[] = [writer('slack'), writer('whatsapp')]) {
  const announce = vi.fn<(recordId: string) => void>();
  const registry = createReactionWriterRegistry({ announce });
  for (const w of writers) registry.register(w);
  const ipc = createMessageReactionsIpc({ db: () => db, writers: registry, now: () => NOW });
  return { ipc, announce, registry };
}

function slackRecord(key: string, reactions: SlackReaction[] = []): { id: string; account: string } {
  const account = activateSlack(db, {
    teamId: 'T0FIXTURE',
    userId: 'U0ME',
    teamName: 'Fixture',
    teamUrl: 'https://fixture.slack.com/',
    enterpriseId: null,
    windowDays: 90,
    now: 1,
  }).id;
  const record = seedRecord(db, 'slack', key, {
    accountId: account,
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') p.reactions = reactions;
    },
  });
  return { id: record.id, account };
}

const rows = () =>
  db.prepare('SELECT * FROM message_reaction_requests ORDER BY created_at,id').all() as ReactionRequestRow[];

describe('the contract', () => {
  it('declares a strict effect that takes only a request id, a record id, one emoji and an action', () => {
    const schema = REQUESTS.messageReactionAction.args;
    const args = { requestId: uuid(), recordId: 'slack:a', emoji: { char: '👍' }, action: 'add' };
    expect(REQUESTS.messageReactionAction.execution).toBe('effect');
    expect(schema.safeParse([args]).success).toBe(true);
    expect(schema.safeParse([{ ...args, emoji: { slackName: '+1::skin-tone-3' } }]).success).toBe(true);
    expect(schema.safeParse([{ ...args, emoji: { slackName: 'shipit' }, action: 'dismiss' }]).success).toBe(true);
    for (const key of ['accountId', 'conversationId', 'ts', 'method', 'token'])
      expect(schema.safeParse([{ ...args, [key]: 'foreign' }]).success).toBe(false);
    expect(schema.safeParse([{ ...args, emoji: { char: '👍', slackName: '+1' } }]).success).toBe(false);
    expect(schema.safeParse([{ ...args, emoji: { char: '' } }]).success).toBe(false);
    expect(schema.safeParse([{ ...args, emoji: { slackName: ':+1:' } }]).success).toBe(false);
    expect(schema.safeParse([{ ...args, action: 'toggle' }]).success).toBe(false);
    expect(schema.safeParse([{ ...args, requestId: 'not-a-uuid' }]).success).toBe(false);
    expect(REQUESTS.messageReactionAction.channel).toBe('brief:messageReactionAction');
  });

  it('refuses a foreign frame before it reads the arguments or calls a writer', () => {
    const { ipc } = harness();
    const handle = vi.spyOn(ipc, 'messageReactionAction');
    const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
    const trusted = { id: 1 };
    registerAll(
      { handle: (channel, fn) => map.set(channel, fn as never) },
      {
        ...Object.fromEntries(
          (Object.keys(REQUESTS) as RequestName[]).map((name) => [
            name,
            () => {
              throw new Error(`stub ${name}`);
            },
          ]),
        ),
        ...ipc,
      } as Handlers,
      { rendererUrl: () => TEST_RENDERER, isBriefWindow: (c) => c === (trusted as never) },
      { now: () => 0, log: () => undefined },
    );
    const call = map.get(REQUESTS.messageReactionAction.channel)!;
    const stranger = { sender: { id: 2 }, senderFrame: { url: TEST_RENDERER, parent: null } } as never;
    const child = { sender: trusted, senderFrame: { url: TEST_RENDERER, parent: {} } } as never;
    const args = { requestId: uuid(), recordId: 'slack:a', emoji: { char: '👍' }, action: 'add' };
    expect(() => call(stranger, args)).toThrow(IpcSenderError);
    expect(() => call(child, args)).toThrow(IpcSenderError);
    expect(handle).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });
});

describe('messageReactionAction', () => {
  it('returns reactions-unsupported for an iMessage record and accepts nothing', async () => {
    const record = seedRecord(db, 'imessage', 'a');
    const { ipc, announce } = harness();
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: record.id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'reactions-unsupported' });
    expect(rows()).toEqual([]);
    expect(announce).not.toHaveBeenCalled();
  });

  it('returns target-unavailable for a deleted record and for a record Brief does not hold', async () => {
    const { id } = slackRecord('a');
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(id);
    const { ipc, registry } = harness();
    const slack = registry.writer('slack') as ReturnType<typeof writer>;
    for (const recordId of [id, 'slack:no-such-record'])
      await expect(
        ipc.messageReactionAction(e, { requestId: uuid(), recordId, emoji: { char: '👍' }, action: 'add' }),
      ).resolves.toEqual({ ok: false, reason: 'target-unavailable' });
    expect(slack.dispatch).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('returns account-unavailable while the account is being removed', async () => {
    const { id, account } = slackRecord('a');
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account);
    const { ipc } = harness();
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'account-unavailable' });
    expect(rows()).toEqual([]);
  });

  it('refuses a Slack name for a WhatsApp record, and accepts a standard character', async () => {
    const record = seedRecord(db, 'whatsapp', 'a');
    const { ipc, registry } = harness();
    const whatsapp = registry.writer('whatsapp') as ReturnType<typeof writer>;
    await expect(
      ipc.messageReactionAction(e, {
        requestId: uuid(),
        recordId: record.id,
        emoji: { slackName: 'heart' },
        action: 'add',
      }),
    ).resolves.toEqual({ ok: false, reason: 'unknown-emoji' });
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: record.id, emoji: { char: 'ok' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'unknown-emoji' });
    expect(whatsapp.dispatch).not.toHaveBeenCalled();
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: record.id, emoji: { char: '❤️' }, action: 'add' }),
    ).resolves.toEqual({ ok: true });
    expect(whatsapp.dispatch).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([
      expect.objectContaining({
        source: 'whatsapp',
        record_id: record.id,
        emoji: '❤️',
        action: 'add',
        state: 'accepted',
      }),
    ]);
  });

  it("refuses a Slack custom name that the record's account does not list, unless the record already has that chip", async () => {
    const { id, account } = slackRecord('a', [{ emoji: 'party-parrot', count: 1, self: false, users: [] }]);
    const { ipc, registry } = harness();
    const slack = registry.writer('slack') as ReturnType<typeof writer>;
    const react = (slackName: string) =>
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { slackName }, action: 'add' });
    await expect(react('shipit')).resolves.toEqual({ ok: false, reason: 'unknown-emoji' });
    // Another account's custom emoji is never accepted for this record.
    const other = activateSlack(db, {
      teamId: 'T0OTHER',
      userId: 'U0ME',
      teamName: 'Other',
      teamUrl: 'https://other.slack.com/',
      enterpriseId: null,
      windowDays: 90,
      now: 1,
    }).id;
    reconcileSlackEmoji(
      db,
      other,
      [{ name: 'shipit', url: 'https://emoji.slack-edge.com/T/shipit/1.png', alias_for: null }],
      1,
    );
    await expect(react('shipit')).resolves.toEqual({ ok: false, reason: 'unknown-emoji' });
    expect(slack.dispatch).not.toHaveBeenCalled();

    reconcileSlackEmoji(
      db,
      account,
      [{ name: 'shipit', url: 'https://emoji.slack-edge.com/T/shipit/1.png', alias_for: null }],
      2,
    );
    await expect(react('shipit')).resolves.toEqual({ ok: true });
    // The stored chip's exact name is accepted though the account does not list it.
    await expect(react('party-parrot')).resolves.toEqual({ ok: true });
    await expect(react('+1::skin-tone-3')).resolves.toEqual({ ok: true });
    await expect(react('+1::skin-tone-9')).resolves.toEqual({ ok: false, reason: 'unknown-emoji' });
    expect(rows().map((r) => r.emoji)).toEqual(['shipit', 'party-parrot', '+1::skin-tone-3']);
    expect(slack.dispatch).toHaveBeenCalledTimes(3);
  });

  it('stores a Slack character as the name of the chip that shows it, else as its Slack name', async () => {
    const { id } = slackRecord('a', [{ emoji: 'thumbsup', count: 1, self: false, users: [] }]);
    const { ipc } = harness();
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: true });
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '🎉' }, action: 'add' }),
    ).resolves.toEqual({ ok: true });
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: 'not emoji' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'unknown-emoji' });
    expect(rows().map((r) => r.emoji)).toEqual(['thumbsup', 'tada']);
  });

  it('calls the writer one time for two calls with one requestId, and for a fast second click', async () => {
    const { id } = slackRecord('a');
    const { ipc, registry, announce } = harness();
    const slack = registry.writer('slack') as ReturnType<typeof writer>;
    const args = { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' } as const;
    const [first, second] = await Promise.all([ipc.messageReactionAction(e, args), ipc.messageReactionAction(e, args)]);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    await expect(ipc.messageReactionAction(e, { ...args, requestId: uuid() })).resolves.toEqual({ ok: true });
    expect(slack.dispatch).toHaveBeenCalledTimes(1);
    expect(slack.dispatch).toHaveBeenCalledWith(expect.objectContaining({ id: args.requestId, emoji: '+1' }));
    expect(rows()).toHaveLength(1);
    const generation = db
      .prepare(
        'SELECT generation FROM source_connections c JOIN source_records r ON r.account_id=c.account_id WHERE r.id=?',
      )
      .pluck()
      .get(id);
    expect(rows()[0]).toMatchObject({ generation, created_at: NOW, state: 'accepted' });
    expect(rows()[0]!.authorization_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows()[0]!.request_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(id);
    // A remove while the add is unresolved is not sent.
    await expect(ipc.messageReactionAction(e, { ...args, requestId: uuid(), action: 'remove' })).resolves.toEqual({
      ok: false,
      reason: 'request-pending',
    });
    expect(slack.dispatch).toHaveBeenCalledTimes(1);
  });

  it('keeps one unresolved WhatsApp request for each message', async () => {
    const record = seedRecord(db, 'whatsapp', 'a');
    const { ipc, registry } = harness();
    const whatsapp = registry.writer('whatsapp') as ReturnType<typeof writer>;
    const react = (char: string) =>
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: record.id, emoji: { char }, action: 'add' });
    await expect(react('❤️')).resolves.toEqual({ ok: true });
    await expect(react('😂')).resolves.toEqual({ ok: false, reason: 'request-pending' });
    expect(whatsapp.dispatch).toHaveBeenCalledTimes(1);
  });

  it('returns helper-unavailable with no writer registered, and the writer refusal otherwise; nothing is accepted', async () => {
    const { id } = slackRecord('a');
    const none = harness([]);
    await expect(
      none.ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'helper-unavailable' });
    const archived = harness([writer('slack', { canReact: () => ({ ok: false, reason: 'archived' }) })]);
    await expect(
      archived.ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'archived' });
    expect(rows()).toEqual([]);
    expect(none.announce).not.toHaveBeenCalled();
  });

  it('dismiss deletes a failed or not-confirmed request, announces it and calls no writer', async () => {
    const { id, account } = slackRecord('a');
    const { ipc, registry, announce } = harness();
    const slack = registry.writer('slack') as ReturnType<typeof writer>;
    const accept = (requestId: string, emoji: string) =>
      acceptReactionRequest(db, {
        id: requestId,
        source: 'slack',
        account_id: account,
        generation: 0,
        record_id: id,
        emoji,
        action: 'add',
        authorization_id: uuid(),
        request_digest: 'd',
        created_at: 1,
      });
    const failed = uuid(),
      unconfirmed = uuid(),
      pending = uuid();
    accept(failed, 'tada');
    settleReactionRequest(db, failed, { failed: 'reaction-limit' }, 2);
    accept(unconfirmed, '+1');
    settleReactionRequest(db, unconfirmed, 'unconfirmed', 2);
    accept(pending, 'eyes');
    const dismiss = (requestId: string, recordId = id) =>
      ipc.messageReactionAction(e, { requestId, recordId, emoji: { slackName: 'tada' }, action: 'dismiss' });
    await expect(dismiss(failed)).resolves.toEqual({ ok: true });
    await expect(dismiss(unconfirmed)).resolves.toEqual({ ok: true });
    expect(reactionRequest(db, failed)).toBeNull();
    expect(reactionRequest(db, unconfirmed)).toBeNull();
    // A pending request is not dismissed, and a request of another record is not touched.
    await expect(dismiss(pending)).resolves.toEqual({ ok: false, reason: 'not-dismissable' });
    await expect(dismiss(pending, 'slack:other')).resolves.toEqual({ ok: false, reason: 'target-unavailable' });
    expect(reactionRequest(db, pending)).toMatchObject({ state: 'accepted' });
    // Dismissing a request that is already gone changes nothing and succeeds.
    await expect(dismiss(failed)).resolves.toEqual({ ok: true });
    expect(slack.dispatch).not.toHaveBeenCalled();
    expect(announce.mock.calls).toEqual([[id], [id]]);
  });

  it('re-checks the account and the target inside the write, and accepts nothing when either changed', async () => {
    const { id, account } = slackRecord('a');
    const removing = harness([
      writer('slack', {
        canReact: () => {
          db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account);
          return { ok: true };
        },
      }),
    ]);
    await expect(
      removing.ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'account-unavailable' });
    db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(account);
    const deleted = harness([
      writer('slack', {
        canReact: () => {
          db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(id);
          return { ok: true };
        },
      }),
    ]);
    await expect(
      deleted.ipc.messageReactionAction(e, { requestId: uuid(), recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'target-unavailable' });
    expect(rows()).toEqual([]);
    expect(removing.announce).not.toHaveBeenCalled();
    expect(deleted.announce).not.toHaveBeenCalled();
  });

  it('returns target-unavailable for a WhatsApp message deleted at the source', async () => {
    const record = seedRecord(db, 'whatsapp', 'a');
    db.prepare("UPDATE whatsapp_messages SET deleted_at=1,deletion_reason='sender-deleted' WHERE record_id=?").run(
      record.id,
    );
    const { ipc, registry } = harness();
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: record.id, emoji: { char: '❤️' }, action: 'add' }),
    ).resolves.toEqual({ ok: false, reason: 'target-unavailable' });
    expect((registry.writer('whatsapp') as ReturnType<typeof writer>).dispatch).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('joins a stored WhatsApp reaction that differs only by U+FE0F, and stores the stored form', async () => {
    const record = seedRecord(db, 'whatsapp', 'a', {
      edit: (p) => {
        if (p.source === 'whatsapp')
          p.reactions = [
            {
              emoji: '❤',
              sender: { jid: '14155552671@s.whatsapp.net', kind: 'phone', value: '+14155552671', name: 'Ana' },
              self: false,
              createdAt: 90,
            },
          ];
      },
    });
    const { ipc } = harness();
    await expect(
      ipc.messageReactionAction(e, { requestId: uuid(), recordId: record.id, emoji: { char: '❤️' }, action: 'add' }),
    ).resolves.toEqual({ ok: true });
    expect(rows().map((r) => r.emoji)).toEqual(['❤']);
  });

  it('settles the request failed with not-dispatched when the writer throws, announces it and returns ok', async () => {
    const { id } = slackRecord('a');
    const { ipc, announce } = harness([
      writer('slack', {
        dispatch: () => {
          throw new Error('writer broke');
        },
      }),
    ]);
    const requestId = uuid();
    await expect(
      ipc.messageReactionAction(e, { requestId, recordId: id, emoji: { char: '👍' }, action: 'add' }),
    ).resolves.toEqual({ ok: true });
    expect(reactionRequest(db, requestId)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
    expect(announce.mock.calls).toEqual([[id], [id]]);
  });

  it('gives the writers the same announce channel as the handler', () => {
    const { registry, announce } = harness();
    registry.announce('slack:a');
    expect(announce).toHaveBeenCalledWith('slack:a');
  });
});

// Value: protects=add-personal-test-profiles D12 for reactions, which the members of a conversation see; fails_when=a
// live profile reacts in a conversation outside the allowlist, or a reaction counts against the send limit, or the
// ordinary profile changes; why_new=task 7.3 follow-up; seam=createMessageReactionsIpc request
describe('the live test send guard', () => {
  let remove = (): void => {};
  afterEach(() => remove());
  /** A Slack record in a direct message with UFRIEND. */
  function slackDirectRecord(): { id: string } {
    const record = slackRecord('guarded');
    const conversation = db
      .prepare('SELECT conversation_id FROM slack_messages WHERE record_id=?')
      .pluck()
      .get(record.id) as string;
    db.prepare(
      `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,dm_user_id,updated_at) VALUES(?,?,'im','Friend','UFRIEND',1)
       ON CONFLICT(account_id,conversation_id) DO UPDATE SET kind='im',dm_user_id='UFRIEND'`,
    ).run(record.account, conversation);
    return record;
  }
  const react = (ipc: ReturnType<typeof harness>['ipc'], recordId: string) =>
    ipc.messageReactionAction(e, { requestId: uuid(), recordId, emoji: { char: '👍' }, action: 'add' });

  it('refuses a Slack reaction in a conversation outside the allowlist and accepts nothing', async () => {
    remove = installTestLiveGuard([{ role: 'slack-friend', sourceKind: 'slack', value: 'Friend' }]);
    const record = slackDirectRecord();
    const { ipc, registry } = harness();
    await expect(react(ipc, record.id)).resolves.toEqual({ ok: false, reason: 'live-test-recipient-refused' });
    expect((registry.writer('slack') as ReturnType<typeof writer>).dispatch).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('accepts a Slack reaction in an allowlisted conversation without counting it as a send', async () => {
    remove = installTestLiveGuard(
      [{ role: 'slack-friend', sourceKind: 'slack', value: 'Friend', providerId: 'UFRIEND' }],
      { sendLimit: 1 },
    );
    const record = slackDirectRecord();
    const { ipc, registry } = harness();
    await expect(react(ipc, record.id)).resolves.toEqual({ ok: true });
    expect((registry.writer('slack') as ReturnType<typeof writer>).dispatch).toHaveBeenCalledOnce();
    expect(liveTestGuardState().dispatched).toBe(0);
  });

  const FRIEND_JID = '12025550143@s.whatsapp.net';
  const GROUP_JID = '120363000000000143@g.us';
  /**
   * A WhatsApp record in the chat `chatJid` (a direct chat with +1 202 555 0143, or a group with that member) of a
   * linked account, so the guard reads the real chat of the message.
   */
  function whatsappRecord(chatJid: string): { id: string } {
    const friend = { jid: FRIEND_JID, kind: 'phone' as const, value: '+12025550143', name: 'Friend' };
    const record = seedRecord(db, 'whatsapp', chatJid === GROUP_JID ? 'group' : 'direct', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.chatKey = chatJid;
        p.nativeKey = JSON.stringify([chatJid, p.messageId]);
        p.chat = { kind: chatJid === GROUP_JID ? 'group' : 'direct', name: 'Friend', members: [friend] };
        p.participants = p.participants.map((row) => (row.self ? row : { ...row, party: friend }));
      },
    });
    db.prepare(
      "INSERT INTO whatsapp_stores(account_id,epoch,own_jid,link_state,created_at) VALUES(?,'e1','12025550199@s.whatsapp.net','linked',1)",
    ).run(record.account_id);
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(record.account_id);
    return record;
  }

  it('refuses a WhatsApp reaction in a direct chat whose number the allowlist holds only for iMessage', async () => {
    remove = installTestLiveGuard([{ role: 'phone', sourceKind: 'imessage', value: '+1 202 555 0143' }]);
    const record = whatsappRecord(FRIEND_JID);
    const { ipc, registry } = harness();
    await expect(react(ipc, record.id)).resolves.toEqual({ ok: false, reason: 'live-test-recipient-refused' });
    expect((registry.writer('whatsapp') as ReturnType<typeof writer>).dispatch).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('accepts a WhatsApp reaction in a direct chat with an allowlisted number, without counting it', async () => {
    remove = installTestLiveGuard([{ role: 'chat-phone', sourceKind: 'whatsapp', value: '(202) 555-0143' }], {
      sendLimit: 1,
    });
    const record = whatsappRecord(FRIEND_JID);
    const { ipc, registry } = harness();
    await expect(react(ipc, record.id)).resolves.toEqual({ ok: true });
    expect((registry.writer('whatsapp') as ReturnType<typeof writer>).dispatch).toHaveBeenCalledOnce();
    expect(liveTestGuardState().dispatched).toBe(0);
  });

  it('refuses a WhatsApp reaction in a group, also when its stored member is allowlisted', async () => {
    remove = installTestLiveGuard([{ role: 'chat-phone', sourceKind: 'whatsapp', value: '+1 202 555 0143' }]);
    const record = whatsappRecord(GROUP_JID);
    const { ipc, registry } = harness();
    await expect(react(ipc, record.id)).resolves.toEqual({ ok: false, reason: 'live-test-recipient-refused' });
    expect((registry.writer('whatsapp') as ReturnType<typeof writer>).dispatch).not.toHaveBeenCalled();
  });

  it('refuses a Slack reaction in a channel, also when its stored members are allowlisted', async () => {
    remove = installTestLiveGuard([
      { role: 'slack-friend', sourceKind: 'slack', value: 'Friend', providerId: 'UFRIEND' },
    ]);
    const record = slackDirectRecord();
    db.prepare(
      `UPDATE slack_conversations SET kind='channel',dm_user_id=NULL,member_ids_json='["U0ME","UFRIEND"]'`,
    ).run();
    const { ipc, registry } = harness();
    await expect(react(ipc, record.id)).resolves.toEqual({ ok: false, reason: 'live-test-recipient-refused' });
    expect((registry.writer('slack') as ReturnType<typeof writer>).dispatch).not.toHaveBeenCalled();
  });

  it('accepts reactions as before under the guard of an ordinary profile', async () => {
    const ordinary = installOrdinaryLiveGuard();
    remove = ordinary.remove;
    const slack = slackDirectRecord();
    const whatsapp = seedRecord(db, 'whatsapp', 'a');
    const { ipc } = harness();
    await expect(react(ipc, slack.id)).resolves.toEqual({ ok: true });
    await expect(react(ipc, whatsapp.id)).resolves.toEqual({ ok: true });
    expect(ordinary.lines).toEqual([]);
  });
});
