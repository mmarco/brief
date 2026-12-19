import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../db/index';
import { activateSlack } from '../db/slack/slackAccounts';
import { setSlackSelection } from '../db/slack/slackConversations';
import { activateWhatsapp } from '../db/whatsapp/whatsappAccounts';
import { getSourceConnection } from '../db/source/sourceAccounts';
import type { SourceKind } from '../source/contract';
import { installConversationImport, requestConversationImport } from './conversationImport';
import type { SyncTrigger } from './sourceSyncScheduler';

let db: Db;
let requests: SyncTrigger[];

beforeEach(() => {
  db = open(':memory:');
  requests = [];
  installConversationImport({
    db: () => db,
    request: (trigger) => requests.push(trigger),
    executionKey: (source: SourceKind, accountId: string) => `${source}:${accountId}`,
  });
});
afterEach(() => {
  installConversationImport(null);
  db.close();
});

function slack() {
  const account = activateSlack(db, {
    teamId: 'T0FIXTURE',
    userId: 'U0ME',
    teamName: 'Test',
    teamUrl: 'https://test.slack.com',
    enterpriseId: null,
    windowDays: 90,
    now: 1,
  });
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'D1','im','Ana',1),(?,'C2','channel','general',1)",
  ).run(account.id, account.id);
  setSlackSelection(
    db,
    account.id,
    [
      { conversationId: 'D1', selected: true },
      { conversationId: 'C2', selected: false },
    ],
    2,
  );
  return { ...account, generation: getSourceConnection(db, account.id).generation };
}

function whatsapp() {
  const account = activateWhatsapp(db, {
    e164: '+15550000001',
    rebind: false,
    ownJid: '15550000001@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  return { ...account, generation: getSourceConnection(db, account.id).generation };
}

// Value: protects=a send never imports a conversation the account's selection excludes (source-sync spec, messaging-polish
// D6); fails_when=requestConversationImport ignores the Slack selection; why_new=conversationImport.ts; seam=ConversationImportPort
it('a Slack conversation outside the selection requests nothing', () => {
  const account = slack();
  requestConversationImport({
    accountId: account.id,
    generation: account.generation,
    source: 'slack',
    nativeConversationId: 'C2',
  });
  expect(requests).toEqual([]);
  requestConversationImport({
    accountId: account.id,
    generation: account.generation,
    source: 'slack',
    nativeConversationId: 'D1',
  });
  expect(requests).toEqual([
    {
      accountId: account.id,
      executionKey: `slack:${account.id}`,
      lane: 'slack',
      generation: account.generation,
      priority: 'manual',
      scope: { conversations: ['D1'] },
    },
  ]);
});

// Value: protects=a WhatsApp send imports that one chat at once (messaging-polish D6); fails_when=the request is
// automatic, unscoped, or names another chat; why_new=conversationImport.ts; seam=ConversationImportPort
it('a WhatsApp chat requests manual priority with its JID', () => {
  const account = whatsapp();
  requestConversationImport({
    accountId: account.id,
    generation: account.generation,
    source: 'whatsapp',
    nativeConversationId: '15550000002@c.us',
  });
  expect(requests).toEqual([
    {
      accountId: account.id,
      executionKey: `whatsapp:${account.id}`,
      lane: 'whatsapp',
      generation: account.generation,
      priority: 'manual',
      scope: { conversations: ['15550000002@s.whatsapp.net'] },
    },
  ]);
});

it('a WhatsApp status or newsletter chat, a stale generation and another source request nothing', () => {
  const account = whatsapp();
  for (const nativeConversationId of ['status@broadcast', '1203630000@newsletter'])
    requestConversationImport({
      accountId: account.id,
      generation: account.generation,
      source: 'whatsapp',
      nativeConversationId,
    });
  requestConversationImport({
    accountId: account.id,
    generation: account.generation + 1,
    source: 'whatsapp',
    nativeConversationId: '15550000002@s.whatsapp.net',
  });
  requestConversationImport({
    accountId: account.id,
    generation: account.generation,
    source: 'slack',
    nativeConversationId: 'D1',
  });
  requestConversationImport({
    accountId: 'missing',
    generation: 1,
    source: 'imessage',
    nativeConversationId: 'chat-guid',
  });
  expect(requests).toEqual([]);
});

it('asks for nothing before main installs its port', () => {
  installConversationImport(null);
  const account = whatsapp();
  expect(() =>
    requestConversationImport({
      accountId: account.id,
      generation: account.generation,
      source: 'whatsapp',
      nativeConversationId: '15550000002@s.whatsapp.net',
    }),
  ).not.toThrow();
});
