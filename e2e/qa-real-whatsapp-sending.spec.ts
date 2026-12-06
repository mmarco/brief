/**
 * Opt-in live acceptance. Start the signed shared app with `npm run dev -- --
 * --user-data-dir=<owned isolated profile> --remote-debugging-port=<port>` and
 * link that profile by scanning its QR before running this test. The native file
 * chooser deliberately requires the operator to select the approved file.
 * No test code launches, relinks, logs out, or interrupts a real account.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { chromium, expect, test } from '@playwright/test';
import { WacliClient } from '../src/connectors/whatsapp/wacli-client.js';
import { BRIEF_SEND_PROTOCOL_VERSION } from '../src/connectors/whatsapp/send-protocol.js';
import { createWhatsappStoreOwnership } from '../src/main/workers/whatsappWorkOwnership.js';
import { conversationHref } from '../src/shared/web/chat.js';

const ENABLED = process.env.BRIEF_WHATSAPP_SEND_QA === '1';
const BODY = 'Brief WhatsApp send test. No reply needed.';
const APPROVED_SHA256 = 'd27b04060dd4b058f14a0a587913c8ef62e4541d4a2c5831c9bc42f69e3a8920';
const BUNDLE = join(process.env.HOME ?? '', 'Library/Application Support/Brief-Dev/Brief-Dev.app');

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for opt-in live WhatsApp acceptance`);
  return value;
}

function cdHash(): string {
  const result = spawnSync('codesign', ['-dvvv', BUNDLE], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Could not inspect the shared Brief-Dev signature');
  const hash = `${result.stdout}${result.stderr}`.match(/CDHash=([0-9a-f]+)/i)?.[1];
  if (!hash) throw new Error('Could not read the shared Brief-Dev CDHash');
  return hash;
}

function readDb<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

test.skip(!ENABLED, 'Live WhatsApp send requires the explicit BRIEF_WHATSAPP_SEND_QA=1 opt-in');

test('approved self-chat text and document use one explicit Send and exact read-only native receipts', async () => {
  test.setTimeout(15 * 60_000); // Human QR/file chooser time is outside automated fixture timing.
  const approvedFile = required('BRIEF_WHATSAPP_SEND_APPROVED_FILE');
  if (!isAbsolute(approvedFile) || basename(approvedFile) !== 'brief-whatsapp-test.txt') {
    throw new Error('Select the approved brief-whatsapp-test.txt by its absolute path.');
  }
  expect(statSync(approvedFile).size).toBe(119);
  expect(createHash('sha256').update(readFileSync(approvedFile)).digest('hex')).toBe(APPROVED_SHA256);
  const rawProfile = required('BRIEF_WHATSAPP_SEND_PROFILE');
  const profile = realpathSync(rawProfile);
  const tempRoot = realpathSync(tmpdir());
  if (!profile.startsWith(`${tempRoot}${sep}`) || !profile.split(sep).at(-1)?.startsWith('brief-whatsapp-real-')) {
    throw new Error('The linked profile must be a fresh, owned brief-whatsapp-real-* directory under the OS temp root');
  }
  if (process.env.BRIEF_WHATSAPP_FIXTURE === '1') throw new Error('Live acceptance cannot use a fixture helper');
  const cdpUrl = new URL(required('BRIEF_WHATSAPP_SEND_CDP_URL'));
  if (
    cdpUrl.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(cdpUrl.hostname) ||
    !/^\d{2,5}$/.test(cdpUrl.port)
  )
    throw new Error('CDP must be an explicit loopback HTTP port');
  const pid = Number(required('BRIEF_WHATSAPP_SEND_DEV_PID'));
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid owned Brief-Dev PID');
  const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (!command.includes('Brief-Dev.app') || !command.trim().split(/\s+/).includes(`--user-data-dir=${rawProfile}`)) {
    throw new Error('Dev app process is not bound to this owned profile');
  }
  const listener = execFileSync('lsof', ['-nP', `-iTCP:${cdpUrl.port}`, '-sTCP:LISTEN', '-Fp'], {
    encoding: 'utf8',
  });
  const listenerFields = listener.trim().split('\n');
  expect(listenerFields.every((field) => /^p\d+$/.test(field) || /^f\S+$/.test(field))).toBe(true);
  expect(listenerFields.filter((field) => field.startsWith('p'))).toEqual([`p${pid}`]);
  const beforeHash = cdHash();
  expect(beforeHash).toBe(required('BRIEF_WHATSAPP_SEND_EXPECTED_CDHASH'));
  if (!existsSync(join(profile, 'brief.db'))) throw new Error('Link the fresh isolated profile by QR before this test');

  const accountKey = required('BRIEF_WHATSAPP_SEND_ACCOUNT_KEY');
  const ownJid = required('BRIEF_WHATSAPP_SEND_OWN_JID');
  const expectedSelfJid = required('BRIEF_WHATSAPP_SEND_SELF_JID');
  if (!/^\d+@s\.whatsapp\.net$/.test(expectedSelfJid) || expectedSelfJid !== ownJid)
    throw new Error('Approved authorized self-chat must use the exact linked own JID');
  const account = readDb<{ id: string; own_jid: string; store_id: string }>(
    profile,
    `SELECT a.id,s.own_jid,s.store_id FROM source_accounts a
     JOIN whatsapp_stores s ON s.account_id=a.id AND s.link_state='linked'
     WHERE a.source='whatsapp' AND a.account_key=?`,
    accountKey,
  );
  expect(account).toHaveLength(1);
  expect(account[0]!.own_jid).toBe(ownJid);
  expect(
    readDb(
      profile,
      'SELECT chat_jid FROM whatsapp_chats WHERE account_id=? AND chat_jid=?',
      account[0]!.id,
      expectedSelfJid,
    ),
  ).toHaveLength(1);
  // A prior attempt with this exact approved body makes a rerun unsafe, even if
  // it was uncertain or no longer visible as an ordinary source message.
  expect(
    readDb(
      profile,
      'SELECT id FROM whatsapp_send_batches WHERE account_id=? AND snapshot_json LIKE ?',
      account[0]!.id,
      `%${BODY}%`,
    ),
  ).toHaveLength(0);
  expect(
    readDb(
      profile,
      'SELECT message_id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND body=? AND direction=?',
      account[0]!.id,
      expectedSelfJid,
      BODY,
      'outgoing',
    ),
  ).toHaveLength(0);

  // A previous pre-Send acceptance run may have staged the one approved file.
  // Reuse only that exact saved draft; opening the chooser again would add a second file.
  const existingDrafts = readDb<{ id: string; body: string; revision: number; parent_id: string | null }>(
    profile,
    `SELECT id,body,revision,parent_id FROM chat_drafts
     WHERE source='whatsapp' AND account_id=? AND conversation_id=?`,
    account[0]!.id,
    expectedSelfJid,
  );
  expect(existingDrafts.length).toBeLessThanOrEqual(1);
  const existingFiles = existingDrafts[0]
    ? readDb<{ filename: string; bytes: number; state: string; digest: string; relative_path: string }>(
        profile,
        'SELECT filename,bytes,state,digest,relative_path FROM chat_draft_files WHERE draft_id=?',
        existingDrafts[0].id,
      )
    : [];
  const resumeApprovedFile = existingFiles.length > 0;
  if (resumeApprovedFile) {
    expect(existingDrafts[0]).toMatchObject({ body: BODY, parent_id: null });
    expect(existingFiles).toHaveLength(1);
    expect(existingFiles[0]).toMatchObject({
      filename: 'brief-whatsapp-test.txt',
      bytes: 119,
      state: 'ready',
      digest: APPROVED_SHA256,
    });
    const existingPreparation = readDb<{ preparation_json: string }>(
      profile,
      'SELECT preparation_json FROM whatsapp_draft_preparations WHERE draft_id=? AND revision=?',
      existingDrafts[0]!.id,
      existingDrafts[0]!.revision,
    );
    expect(existingPreparation).toHaveLength(1);
    expect(JSON.parse(existingPreparation[0]!.preparation_json)).toEqual({
      version: 1,
      recipientProofs: [],
      conversationJid: expectedSelfJid,
      group: null,
      quote: null,
      mentions: [],
    });
    const existingRoot = realpathSync(join(profile, 'chat-draft-files'));
    const existingCopy = realpathSync(join(existingRoot, existingFiles[0]!.relative_path));
    if (!existingCopy.startsWith(`${existingRoot}${sep}`))
      throw new Error('The staged file escaped the owned private root');
    expect(createHash('sha256').update(readFileSync(existingCopy)).digest('hex')).toBe(APPROVED_SHA256);
  }

  const browser = await chromium.connectOverCDP(cdpUrl.toString());
  try {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith('http://localhost:'));
    if (!page) throw new Error('The owned Brief-Dev renderer is not available through CDP');
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'whatsapp', accountId: account[0]!.id, nativeConversationId: expectedSelfJid }),
    );
    await expect(page.getByText(required('BRIEF_WHATSAPP_SEND_SELF_LABEL'), { exact: true }).first()).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible();
    await composer.fill(BODY);
    if (!resumeApprovedFile) {
      console.log('Select ONLY the approved brief-whatsapp-test.txt in the native file chooser.');
      await page.getByRole('button', { name: 'Attach files', exact: true }).click({ timeout: 10 * 60_000 });
    }
    await expect(page.locator('.chat-draft-files')).toContainText('brief-whatsapp-test.txt', { timeout: 10 * 60_000 });
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 60_000 });
    const drafts = readDb<{ id: string; body: string; revision: number; parent_id: string | null }>(
      profile,
      `SELECT id,body,revision,parent_id FROM chat_drafts
       WHERE source='whatsapp' AND account_id=? AND conversation_id=?`,
      account[0]!.id,
      expectedSelfJid,
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ body: BODY, parent_id: null });
    expect(readDb(profile, 'SELECT native_id FROM chat_draft_recipients WHERE draft_id=?', drafts[0]!.id)).toEqual([]);
    const preparation = readDb<{ preparation_json: string }>(
      profile,
      'SELECT preparation_json FROM whatsapp_draft_preparations WHERE draft_id=? AND revision=?',
      drafts[0]!.id,
      drafts[0]!.revision,
    );
    expect(preparation).toHaveLength(1);
    expect(JSON.parse(preparation[0]!.preparation_json)).toEqual({
      version: 1,
      recipientProofs: [],
      conversationJid: expectedSelfJid,
      group: null,
      quote: null,
      mentions: [],
    });
    const selected = readDb<{ filename: string; bytes: number; state: string; digest: string; relative_path: string }>(
      profile,
      'SELECT filename,bytes,state,digest,relative_path FROM chat_draft_files WHERE draft_id=?',
      drafts[0]!.id,
    );
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({
      filename: 'brief-whatsapp-test.txt',
      bytes: 119,
      state: 'ready',
      digest: APPROVED_SHA256,
    });
    const fileRoot = realpathSync(join(profile, 'chat-draft-files'));
    const heldCopy = realpathSync(join(fileRoot, selected[0]!.relative_path));
    if (!heldCopy.startsWith(`${fileRoot}${sep}`)) throw new Error('The staged file escaped the owned private root');
    expect(createHash('sha256').update(readFileSync(heldCopy)).digest('hex')).toBe(APPROVED_SHA256);
    await expect(
      page.locator('.chat-whatsapp-preview li').filter({ hasText: 'brief-whatsapp-test.txt' }),
    ).toContainText('Document', { timeout: 60_000 });
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click(); // Sole authorized provider write.

    type Operation = {
      id: string;
      kind: string;
      state: string;
      native_message_id: string | null;
      request_digest: string;
      part_json: string;
      account_jid: string;
      store_binding: string;
      target_jid: string;
    };
    const operations = () =>
      readDb<Operation>(
        profile,
        `SELECT o.id,o.kind,o.state,o.native_message_id,o.request_digest,o.part_json,b.account_jid,b.store_binding,b.target_jid
       FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
       WHERE b.account_id=? AND b.snapshot_json LIKE ? ORDER BY o.part_index`,
        account[0]!.id,
        `%${BODY}%`,
      );
    await expect.poll(() => operations().map((row) => row.state), { timeout: 120_000 }).toEqual(['sent', 'sent']);
    const sent = operations();
    expect(sent.map((row) => row.kind)).toEqual(['text', 'file']);
    const acceptedParts = sent.map((row) => [row.request_digest, row.part_json]);
    const helperPath = realpathSync(required('BRIEF_WHATSAPP_SEND_WACLI_PATH'));
    expect(helperPath).toBe(realpathSync(required('BRIEF_WACLI_BINARY')));
    const helper = new WacliClient({
      binaryPath: helperPath,
      storeDir: join(profile, 'whatsapp/stores', account[0]!.store_id),
      ownership: createWhatsappStoreOwnership(),
    });
    for (const operation of sent) {
      expect(operation.account_jid).toBe(ownJid);
      expect(operation.target_jid).toBe(expectedSelfJid);
      expect(operation.native_message_id).toBeTruthy();
      const wire = readDb<{ request_digest: string }>(
        profile,
        'SELECT request_digest FROM whatsapp_send_wire_requests WHERE operation_id=?',
        operation.id,
      );
      expect(wire).toHaveLength(1);
      const status = await helper.operationStatus({
        protocolVersion: BRIEF_SEND_PROTOCOL_VERSION,
        operationId: operation.id,
        accountJid: ownJid,
        storeBinding: operation.store_binding,
      });
      expect(status.state).toBe('acknowledged');
      expect(status.requestDigest).toBe(wire[0]!.request_digest);
      expect(status.nativeId).toBe(operation.native_message_id);
      await expect
        .poll(
          () =>
            readDb(
              profile,
              'SELECT message_id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND message_id=?',
              account[0]!.id,
              expectedSelfJid,
              operation.native_message_id,
            ).length,
          { timeout: 60_000 },
        )
        .toBe(1);
    }
    const finalOperations = operations();
    expect(finalOperations).toHaveLength(2);
    if (
      finalOperations.some(
        (row, index) => row.request_digest !== acceptedParts[index]?.[0] || row.part_json !== acceptedParts[index]?.[1],
      )
    )
      throw new Error('An accepted WhatsApp send part changed after helper confirmation');
    expect(cdHash()).toBe(beforeHash);
  } finally {
    await browser.close(); // Leave the user-owned app and linked isolated profile intact.
  }
});
