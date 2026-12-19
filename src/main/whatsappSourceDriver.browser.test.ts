/** The real WhatsApp driver and client against an isolated, synthetic WA-JS page and an in-memory database. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../db';
import { activateWhatsapp, whatsappStoreFor } from '../db/whatsapp/whatsappAccounts';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { createWhatsappBrowserClient, type WhatsappHeldPage } from '../connectors/whatsapp/browser/client';
import { createWaJsFixture, type WaJsFixture } from '../connectors/whatsapp/browser/__fixtures__/waJsPage';
import { runWhatsappSpec, type WhatsappSourceSpec } from './whatsappSourceDriver';

const NOW = Date.UTC(2026, 11, 15, 12);
const DAY = 86_400_000;
const ANA = '15550002222@s.whatsapp.net';
const FAMILY = '120363001@g.us';
const DEE = '15550005555@s.whatsapp.net';
const ORIGINS = {
  signIn: 'https://web.whatsapp.com',
  siteDataDomains: ['whatsapp.com'],
  app: { web: 'https://web.whatsapp.com' },
} as WhatsappSourceSpec['browser']['origins'];
let fixture: WaJsFixture;
let db: Db;
let workDir: string;

beforeEach(() => {
  fixture = createWaJsFixture({ now: NOW });
  db = open(':memory:');
  workDir = mkdtempSync(join(tmpdir(), 'brief-wa-js-driver-'));
});
afterEach(() => {
  db.close();
  rmSync(workDir, { recursive: true, force: true });
});

function harness() {
  let time = NOW;
  const held: WhatsappHeldPage = { listed: new Map(), chats: new Map() };
  const account = activateWhatsapp(db, {
    e164: '+15550001234',
    rebind: true,
    ownJid: '15550001234@s.whatsapp.net',
    lowerBound: NOW - 365 * DAY,
    now: NOW,
  });
  const run = (over: Partial<WhatsappSourceSpec> = {}) => {
    time += 1_000;
    const generation = getSourceConnection(db, account.id).generation;
    const spec: WhatsappSourceSpec = {
      kind: 'whatsapp',
      sourceAccount: { ...account, generation },
      storeDir: join(workDir, 'work'),
      storeEpoch: whatsappStoreFor(db, account.id)!.epoch,
      ownJid: '15550001234@s.whatsapp.net',
      backfillDays: 365,
      step: 'messages',
      browser: { endpoint: '', account: { provider: 'whatsapp', accountKey: account.key }, origins: ORIGINS },
      ...over,
    };
    return runWhatsappSpec(db, spec, {
      signal: new AbortController().signal,
      region: 'US',
      filesRoot: join(workDir, 'files'),
      now: () => time,
      source: createWhatsappBrowserClient(fixture.page, {
        origins: ORIGINS,
        pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
        signal: new AbortController().signal,
        ownJid: '15550001234@s.whatsapp.net',
        now: () => time,
        held,
      }),
    });
  };
  return { account, run, held };
}
const count = (chat: string): number =>
  (db.prepare('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?').get(chat) as { n: number }).n;
const message = (chat: string, id: string) =>
  db.prepare('SELECT body FROM whatsapp_messages WHERE chat_jid=? AND message_id=?').get(chat, id) as
    { body: string } | undefined;

describe('WhatsApp driver with synthetic WA-JS', () => {
  it('commits direct and group messages without a browser or rendered chat activation', async () => {
    const { run } = harness();
    const result = await run();
    expect(result.walkComplete).toBe(true);
    expect(count(ANA)).toBe(3);
    expect(count(FAMILY)).toBe(2);
    expect(count(DEE)).toBe(1);
    expect(fixture.reads.filter((r) => r.mode === 'messages')).toHaveLength(3);
  });

  // Value: protects=a send imports the recent messages of its one chat only (messaging-polish D6); fails_when=a scoped
  // check opens another chat, asks for older messages, or completes the walk; why_new=WhatsappSourceSpec.conversations;
  // seam=runWhatsappSpec
  it('a scoped check reads only the asked chat, through its recent messages', async () => {
    const { run } = harness();
    const result = await run({ conversations: [ANA] });
    expect(result.walkComplete).toBe(false);
    expect(count(ANA)).toBe(3);
    expect(count(FAMILY)).toBe(0);
    expect(count(DEE)).toBe(0);
    const reads = fixture.reads.filter((r) => r.mode === 'messages') as Array<{ anchor?: string }>;
    expect(reads).toHaveLength(1);
    expect(reads[0]?.anchor).toBeUndefined();
  });

  it('deduplicates a repeat check and keeps existing message identity', async () => {
    const { run } = harness();
    await run();
    await run();
    expect(count(ANA)).toBe(3);
    expect(count(FAMILY)).toBe(2);
    expect(count(DEE)).toBe(1);
  });

  it('keeps stored text when a later message read has incomplete body evidence', async () => {
    const { run } = harness();
    await run();
    const ana = fixture.chats.find((c) => c.name === 'Ana')!;
    ana.messages[0]!.omitField = true;
    fixture.add(ana.jid, { id: 'ANA5', at: NOW - 30_000, text: 'Later', senderName: 'Ana' });
    await run({ reconcile: true });
    expect(message(ANA, 'ANA1')?.body).toBe('Dinner at 8?');
    expect(message(ANA, 'ANA5')?.body).toBe('Later');
  });

  it('repairs a failed stored body on a later WA-JS read', async () => {
    const { run } = harness();
    await run();
    db.prepare(
      "UPDATE whatsapp_messages SET body='',body_status='failed',normalized_body='',normalized_status='failed' WHERE message_id='ANA1'",
    ).run();
    fixture.chats.find((c) => c.name === 'Ana')!.messages[0]!.text = 'Recovered';
    await run({ reconcile: true });
    expect(message(ANA, 'ANA1')?.body).toBe('Recovered');
    expect(count(ANA)).toBe(3);
  });

  it('corrects failed empty history notices without creating new ones or replacing readable text', async () => {
    const { run, held } = harness();
    await run();
    db.prepare(
      "UPDATE whatsapp_messages SET body='',body_status='failed',normalized_body='',normalized_status='failed' WHERE message_id='ANA1'",
    ).run();
    const messages = fixture.chats.find((c) => c.name === 'Ana')!.messages;
    const notice = { kind: 'message_history_notice', omitField: true };
    Object.assign(messages[0]!, notice);
    Object.assign(messages[1]!, notice);
    messages.push({ ...messages[0]!, id: 'ANA6' });
    held.chats.clear();
    await run({ reconcile: true });
    expect(db.prepare("SELECT body_status FROM whatsapp_messages WHERE message_id='ANA1'").get()).toEqual({
      body_status: 'source-empty',
    });
    expect(db.prepare("SELECT body_status FROM whatsapp_messages WHERE message_id='ANA2'").get()).toEqual({
      body_status: 'ok',
    });
    expect(count(ANA)).toBe(3);
  });

  it('does not import a WA-JS partial result as proof that stored messages disappeared', async () => {
    const { run } = harness();
    await run();
    fixture.chats.find((c) => c.name === 'Ana')!.messages.splice(0, 1);
    await run({ reconcile: true });
    expect(message(ANA, 'ANA1')?.body).toBe('Dinner at 8?');
  });
});
