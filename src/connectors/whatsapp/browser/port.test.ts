/**
 * The WhatsApp composer path in the page (add-browser-session-sources D1, D6, tasks 9.5 and 9.6) on fixture pages of
 * WhatsApp Web: the conversation read-back, 1 dispatch, the provider's confirmation, and status reads that never send.
 */
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileNodeId } from '../../../shared/node/fileNodeId';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { mapWhatsappSendEnvelope } from '../source-mapper';
import type { BriefSendRequest } from '../send-protocol';
import { createWhatsappBrowserPort, type WhatsappBrowserPortOptions, type WhatsappDispatchEvidence } from './port';
import {
  createWhatsappWebFixture,
  ownWhatsappChat,
  WA_FIXTURE_OWN_LID,
  type WhatsappWebFixture,
} from './__fixtures__/whatsappWeb';

const NOW = Date.now();
const OWN = '15550001234@s.whatsapp.net';
const ANA = '15550002222@s.whatsapp.net';
const FAMILY = '120363001@g.us';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: WhatsappWebFixture;
let page: Page;
let n = 0;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-port-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

const options = (over: Partial<WhatsappBrowserPortOptions> = {}): WhatsappBrowserPortOptions => ({
  origins: server.origins('whatsapp'),
  pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
  signal: new AbortController().signal,
  ownJid: OWN,
  loadTimeoutMs: 5_000,
  confirmTimeoutMs: 2_000,
  ...over,
});

const text = (over: Partial<BriefSendRequest> = {}): BriefSendRequest => ({
  protocolVersion: 1,
  operationId: `op-${++n}`,
  authorizationId: `auth-${n}`,
  accountJid: OWN,
  storeBinding: 'binding',
  kind: 'text',
  targetJid: ANA,
  text: 'On my way',
  ...over,
});

const mapContext = {
  region: 'US',
  ownJid: OWN,
  chatName: 'Ana',
  members: [ANA],
  name: () => null,
  reactions: [],
};

describe.skipIf(process.platform === 'win32')('the WhatsApp composer path in the page (task 9.5)', () => {
  it('sends a text once and confirms it from the rendered chat', async () => {
    const port = createWhatsappBrowserPort(page, options());
    const request = text();
    const outcome = await port.executeOperation(request);
    expect(outcome).toMatchObject({ operationId: request.operationId, state: 'acknowledged' });
    const sent = fixture.chat('15550002222@c.us').messages.at(-1)!;
    expect(outcome.nativeId).toBe(sent.id);
    expect(fixture.sends()).toEqual([
      { chat: '15550002222@c.us', text: 'On my way', quoted: null, mentions: [], file: null },
    ]);
    // The acknowledgement has the form the send worker verifies and publishes.
    expect(mapWhatsappSendEnvelope(outcome.envelope, mapContext)).toMatchObject({
      messageId: sent.id,
      body: 'On my way',
      direction: 'outgoing',
    });
  }, 60_000);

  it('quotes a message and mentions a member in a group through the page', async () => {
    const port = createWhatsappBrowserPort(page, options());
    const outcome = await port.executeOperation(
      text({
        targetJid: FAMILY,
        text: 'Thanks @15550003333 for these',
        mentions: ['15550003333@s.whatsapp.net'],
        quote: { messageId: 'FAM1', senderJid: '15550003333@s.whatsapp.net', chatJid: FAMILY },
      }),
    );
    expect(outcome).toMatchObject({ state: 'acknowledged' });
    expect(fixture.sends()).toEqual([
      {
        chat: '120363001@g.us',
        text: expect.stringMatching(/^Thanks @15550003333\s+for these$/),
        quoted: 'FAM1',
        mentions: ['15550003333@c.us'],
        file: null,
      },
    ]);
  }, 60_000);

  it('a conversation that the page does not show, or a quote it does not show, gives not sent', async () => {
    const port = createWhatsappBrowserPort(page, options());
    expect(await port.executeOperation(text({ targetJid: '15559990000@s.whatsapp.net' }))).toMatchObject({
      state: 'failed-before-dispatch',
      reason: 'target-unavailable',
    });
    expect(
      await port.executeOperation(text({ quote: { messageId: 'NOPE', senderJid: ANA, chatJid: ANA } })),
    ).toMatchObject({ state: 'failed-before-dispatch' });
    // Another account's request is refused before the page is touched.
    expect(await port.executeOperation(text({ accountJid: '15559999999@s.whatsapp.net' }))).toMatchObject({
      state: 'failed-before-dispatch',
      reason: 'account-mismatch',
    });
    expect(fixture.sends()).toEqual([]);
  }, 60_000);

  it('an unconfirmed send is uncertain and never sent again; status reads never dispatch', async () => {
    const recorded = new Map<string, WhatsappDispatchEvidence>();
    const port = createWhatsappBrowserPort(
      page,
      options({ recordDispatch: (operationId, evidence) => void recorded.set(operationId, evidence) }),
    );
    fixture.nextWrite('drop');
    const request = text({ text: 'Maybe sent' });
    expect(await port.executeOperation(request)).toMatchObject({ state: 'uncertain' });
    expect(fixture.sends()).toHaveLength(1);
    // The clock stays: the status read finds no acknowledged message and sends nothing.
    expect(
      await port.operationStatus({
        protocolVersion: 1,
        operationId: request.operationId,
        accountJid: OWN,
        storeBinding: 'binding',
      }),
    ).toMatchObject({ state: 'uncertain' });
    expect(fixture.sends()).toHaveLength(1);
    // After a restart, the journal's request is looked for in the chat; WhatsApp acknowledged it meanwhile.
    fixture.chat('15550002222@c.us').messages.at(-1)!.pending = false;
    fixture.add('15550005555@c.us', { id: 'DEE9', at: NOW, text: 'unrelated', senderName: 'Dee' });
    await page.waitForFunction(`!document.querySelector('#main [data-icon="msg-time"]')`);
    const later = createWhatsappBrowserPort(
      page,
      options({
        requestFor: () => ({ ...request }),
        dispatchFor: () => recorded.get(request.operationId) ?? null,
      }),
    );
    const status = await later.operationStatus({
      protocolVersion: 1,
      operationId: `${request.operationId}-journal`,
      accountJid: OWN,
      storeBinding: 'binding',
    });
    expect(status).toMatchObject({
      state: 'acknowledged',
      nativeId: fixture.chat('15550002222@c.us').messages.at(-1)!.id,
    });
    expect(fixture.sends()).toHaveLength(1);
  }, 60_000);

  it('a status read after a restart never counts an older identical message (review 14.1, finding 1)', async () => {
    // An older own message with the same text is in the chat before the dispatch.
    fixture.add('15550002222@c.us', { id: 'OLD1', at: NOW - 3 * 60 * 60_000, text: 'Again', fromMe: true });
    const recorded = new Map<string, WhatsappDispatchEvidence>();
    const port = createWhatsappBrowserPort(
      page,
      options({ recordDispatch: (operationId, evidence) => void recorded.set(operationId, evidence) }),
    );
    fixture.nextWrite('drop');
    const request = text({ text: 'Again' });
    expect(await port.executeOperation(request)).toMatchObject({ state: 'uncertain' });
    const evidence = recorded.get(request.operationId);
    expect(evidence?.before).toContain('OLD1');
    const lookup = (operationId: string) => ({
      protocolVersion: 1 as const,
      operationId,
      accountJid: OWN,
      storeBinding: 'binding',
    });
    // After a restart: the older message is the only acknowledged match, and it is never the proof.
    const later = createWhatsappBrowserPort(
      page,
      options({ requestFor: () => ({ ...request }), dispatchFor: () => evidence ?? null }),
    );
    expect(await later.operationStatus(lookup(`${request.operationId}-a`))).toMatchObject({ state: 'uncertain' });
    // With no dispatch evidence in the journal, the outcome stays uncertain.
    fixture.chat('15550002222@c.us').messages.at(-1)!.pending = false;
    fixture.add('15550005555@c.us', { id: 'DEE8', at: NOW, text: 'unrelated', senderName: 'Dee' });
    await page.waitForFunction(`!document.querySelector('#main [data-icon="msg-time"]')`);
    const blind = createWhatsappBrowserPort(page, options({ requestFor: () => ({ ...request }) }));
    expect(await blind.operationStatus(lookup(`${request.operationId}-b`))).toMatchObject({ state: 'uncertain' });
    // With the evidence, the 1 new acknowledged message confirms it.
    expect(await later.operationStatus(lookup(`${request.operationId}-c`))).toMatchObject({
      state: 'acknowledged',
      nativeId: fixture.chat('15550002222@c.us').messages.at(-1)!.id,
    });
    expect(fixture.sends()).toHaveLength(1);
  }, 60_000);

  it("adds and removes the user's own reaction on the chat's rules, and confirms it from the message", async () => {
    const port = createWhatsappBrowserPort(page, options());
    const react = (emoji: string) =>
      port.executeOperation({
        protocolVersion: 1,
        operationId: `op-${++n}`,
        authorizationId: `auth-${n}`,
        accountJid: OWN,
        storeBinding: 'binding',
        targetJid: ANA,
        kind: 'reaction',
        reaction: { messageId: 'ANA1', senderJid: null, emoji },
      });
    const added = await react('👍');
    expect(added).toMatchObject({
      state: 'acknowledged',
      envelope: { kind: 'reaction', chatJid: ANA, reaction: { targetMessageId: 'ANA1', emoji: '👍' }, stored: true },
    });
    expect(port.held.reactions(ANA).filter((r) => r.reaction_to_id === 'ANA1')).toEqual([
      expect.objectContaining({ reaction_to_id: 'ANA1', emoji: '👍', from_me: 1 }),
    ]);
    expect(await react('')).toMatchObject({ state: 'acknowledged' });
    expect(fixture.chat('15550002222@c.us').messages[0]!.reactions ?? []).toEqual([]);
    // An emoji that WhatsApp's tray does not offer is not sent.
    expect(await react('🦄')).toMatchObject({ state: 'failed-before-dispatch' });
    expect(fixture.reactions().map((r) => r.emoji)).toEqual(['👍', '👍']);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('the own "message yourself" chat, as the real page shows it', () => {
  const SELF = `${WA_FIXTURE_OWN_LID}@lid`;
  beforeEach(() => {
    fixture.chats.push(ownWhatsappChat(NOW));
  });

  it('a write to the own number opens the own chat by its own id, then sends, quotes and reacts', async () => {
    const port = createWhatsappBrowserPort(page, options());
    const sent = await port.executeOperation(text({ targetJid: OWN, text: 'Brief check post' }));
    expect(sent).toMatchObject({ state: 'acknowledged' });
    const self = fixture.chat(SELF);
    expect(sent.nativeId).toBe(self.messages.at(-1)!.id);
    const reply = await port.executeOperation(
      text({
        targetJid: OWN,
        text: 'Brief check reply',
        quote: { messageId: sent.nativeId!, senderJid: OWN, chatJid: OWN },
      }),
    );
    expect(reply).toMatchObject({ state: 'acknowledged' });
    expect(self.messages.at(-1)).toMatchObject({ id: reply.nativeId, quoted: sent.nativeId });
    const react = (emoji: string) =>
      port.executeOperation({
        protocolVersion: 1,
        operationId: `op-${++n}`,
        authorizationId: `auth-${n}`,
        accountJid: OWN,
        storeBinding: 'binding',
        targetJid: OWN,
        kind: 'reaction',
        reaction: { messageId: sent.nativeId!, senderJid: null, emoji },
      });
    expect(await react('👍')).toMatchObject({ state: 'acknowledged', envelope: { present: true } });
    expect(await react('')).toMatchObject({ state: 'acknowledged', envelope: { present: false } });
    expect(self.messages.find((m) => m.id === sent.nativeId)!.reactions ?? []).toEqual([]);
    expect(fixture.sends().map((s) => [s.chat, s.quoted])).toEqual([
      [SELF, null],
      [SELF, sent.nativeId],
    ]);
    expect(fixture.reactions().map((r) => r.emoji)).toEqual(['👍', '👍']);
    expect([...fixture.opened().keys()]).toEqual([SELF]);
  }, 60_000);

  it('refuses the own chat when its id is not the page’s own id, before anything is typed', async () => {
    const port = createWhatsappBrowserPort(page, options());
    expect(await port.status()).toMatchObject({ authenticated: true });
    await page.evaluate(`localStorage.setItem('WALid', JSON.stringify('999999999999999:1@lid'))`);
    expect(await port.executeOperation(text({ targetJid: OWN }))).toMatchObject({
      state: 'failed-before-dispatch',
      reason: 'target-unavailable',
    });
    expect(fixture.sends()).toEqual([]);
    expect(fixture.opened().size).toBe(0);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')(
  'WhatsApp file send in the page, and no group creation (task 9.6)',
  () => {
    /** A staged file of the attempt, in an isolated folder. */
    function staged(bytes = 'fixture document bytes') {
      const dir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-staged-'));
      const path = join(dir, 'report.pdf');
      writeFileSync(path, bytes);
      const node = statSync(path, { bigint: true });
      return {
        dir,
        file: {
          path,
          sha256: 'a'.repeat(64),
          size: Buffer.byteLength(bytes),
          name: 'report.pdf',
          mime: 'application/pdf',
          presentation: 'document' as const,
          expectedDevice: fileNodeId(node.dev),
          expectedInode: fileNodeId(node.ino),
        },
      };
    }
    const group = (name: string): BriefSendRequest => ({
      protocolVersion: 1,
      operationId: `op-${++n}`,
      authorizationId: `auth-${n}`,
      accountJid: OWN,
      storeBinding: 'binding',
      kind: 'create-group',
      group: { name, members: [ANA, '15550005555@s.whatsapp.net'] },
    });

    it('sends a staged file once with its caption and confirms it from the chat', async () => {
      const { dir, file } = staged();
      try {
        const port = createWhatsappBrowserPort(page, options());
        const outcome = await port.executeOperation(text({ kind: 'file', text: 'The report', file }));
        expect(outcome).toMatchObject({ state: 'acknowledged' });
        expect(fixture.sends()).toEqual([
          {
            chat: '15550002222@c.us',
            text: 'The report',
            quoted: null,
            mentions: [],
            file: { name: 'report.pdf', size: file.size },
          },
        ]);
        expect(mapWhatsappSendEnvelope(outcome.envelope, mapContext)).toMatchObject({
          body: 'The report',
          attachments: [expect.objectContaining({ mediaType: 'document', filename: 'report.pdf', size: file.size })],
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    it('reports a caption that arrived without its file as partial, and sends nothing again', async () => {
      const { dir, file } = staged();
      try {
        fixture.failNextUpload();
        const port = createWhatsappBrowserPort(page, options());
        const request = text({ kind: 'file', text: 'Half of it', file });
        expect(await port.executeOperation(request)).toMatchObject({ state: 'uncertain', reason: 'partial' });
        expect(
          await port.operationStatus({
            protocolVersion: 1,
            operationId: request.operationId,
            accountJid: OWN,
            storeBinding: 'binding',
          }),
        ).toMatchObject({ state: 'uncertain' });
        expect(fixture.sends()).toHaveLength(1);
        expect(fixture.sends()[0]!.file).toBeNull();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    it('refuses a staged file that changed before any upload', async () => {
      const { dir, file } = staged();
      try {
        writeFileSync(file.path, 'changed after the attempt froze it');
        const port = createWhatsappBrowserPort(page, options());
        expect(await port.executeOperation(text({ kind: 'file', text: '', file }))).toMatchObject({
          state: 'failed-before-dispatch',
          reason: 'file-changed',
        });
        expect(fixture.sends()).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    it('answers a group creation as unavailable and does not touch the page (owner decision 2026-12-06)', async () => {
      const chats = fixture.chats.length;
      const port = createWhatsappBrowserPort(page, options());
      const request = group('Weekend plans');
      expect(await port.executeOperation(request)).toMatchObject({
        operationId: request.operationId,
        state: 'failed-before-dispatch',
        reason: 'group-creation-unavailable',
      });
      // A status read of it reads nothing and confirms nothing.
      expect(
        await port.operationStatus({
          protocolVersion: 1,
          operationId: request.operationId,
          accountJid: OWN,
          storeBinding: 'binding',
        }),
      ).toMatchObject({ state: 'failed-before-dispatch', reason: 'group-creation-unavailable' });
      expect(page.url()).toBe('about:blank');
      expect(fixture.sends()).toEqual([]);
      expect(fixture.opened().size).toBe(0);
      expect(fixture.chats).toHaveLength(chats);
    }, 60_000);

    it('an interrupted send or upload is uncertain and counts exactly 1 external write each', async () => {
      const { dir, file } = staged();
      try {
        // Each interruption runs in its own isolated fixture account (a fresh profile state).
        for (const make of [
          () => text({ text: 'Interrupted text' }),
          () => text({ kind: 'file', text: 'Interrupted upload', file }),
        ]) {
          fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW });
          await page.goto('about:blank');
          fixture.nextWrite('drop');
          const port = createWhatsappBrowserPort(page, options({ confirmTimeoutMs: 1_000 }));
          const request = make();
          expect(await port.executeOperation(request)).toMatchObject({ state: 'uncertain' });
          await port.operationStatus({
            protocolVersion: 1,
            operationId: request.operationId,
            accountJid: OWN,
            storeBinding: 'binding',
          });
          expect(fixture.sends()).toHaveLength(1);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 90_000);
  },
);
