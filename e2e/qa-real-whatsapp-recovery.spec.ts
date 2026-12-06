/**
 * Opt-in recovery of the one approved authorized self-chat batch after its text
 * reached the helper but Brief held delivery uncertain. This never starts a
 * fresh text Send or repeats an uncertain part. The operator launches the
 * signed shared app with npm run dev and supplies the exact held IDs.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { WacliClient } from '../src/connectors/whatsapp/wacli-client.js';
import { BRIEF_SEND_PROTOCOL_VERSION } from '../src/connectors/whatsapp/send-protocol.js';
import { createWhatsappStoreOwnership } from '../src/main/workers/whatsappWorkOwnership.js';
import { conversationHref } from '../src/shared/web/chat.js';

const ENABLED = process.env.BRIEF_WHATSAPP_SEND_RECOVERY_QA === '1';
const BODY = 'Brief WhatsApp send test. No reply needed.';
const APPROVED_FILE = join(process.cwd(), '.superpowers/sdd/tasks/brief-whatsapp-test.txt');
const APPROVED_SHA256 = 'd27b04060dd4b058f14a0a587913c8ef62e4541d4a2c5831c9bc42f69e3a8920';
const BUNDLE = join(process.env.HOME ?? '', 'Library/Application Support/Brief-Dev/Brief-Dev.app');

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the explicit recovery-only QA`);
  return value;
}

function readDb<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only=ON');
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

function cdHash(): string {
  const result = spawnSync('codesign', ['-dvvv', BUNDLE], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Could not inspect shared Brief-Dev signature');
  const hash = `${result.stdout}${result.stderr}`.match(/CDHash=([0-9a-f]+)/i)?.[1];
  if (!hash) throw new Error('Could not read shared Brief-Dev CDHash');
  return hash;
}

type Batch = {
  account_id: string;
  account_jid: string;
  store_binding: string;
  target_jid: string;
  draft_revision: number;
  snapshot_json: string;
};
type Operation = {
  id: string;
  kind: string;
  state: string;
  native_message_id: string | null;
  request_digest: string;
  part_index: number;
};
type Snapshot = {
  draftId: string;
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
  targetJid: string;
  text: string;
  mentions: unknown[];
  quote: unknown;
  files: { id: string; sha256: string; bytes: number; filename: string; presentation: string }[];
};

test.skip(!ENABLED, 'Recovery requires explicit BRIEF_WHATSAPP_SEND_RECOVERY_QA=1');

test('approved text recovers by Check or startup, then a new click sends only its held file', async () => {
  test.setTimeout(10 * 60_000);
  if (process.env.BRIEF_WHATSAPP_SEND_QA === '1')
    throw new Error('Fresh-send QA must not be enabled during recovery-only QA');
  if (process.env.BRIEF_WHATSAPP_FIXTURE === '1') throw new Error('Recovery QA cannot use a fixture helper');
  const rawProfile = required('BRIEF_WHATSAPP_SEND_PROFILE');
  const profile = realpathSync(rawProfile);
  const tempRoot = realpathSync(tmpdir());
  if (!profile.startsWith(`${tempRoot}${sep}`) || !profile.split(sep).at(-1)?.startsWith('brief-whatsapp-real-'))
    throw new Error('Recovery requires the exact owned isolated profile');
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
  if (!command.includes('Brief-Dev.app') || !command.trim().split(/\s+/).includes(`--user-data-dir=${rawProfile}`))
    throw new Error('Dev app process is not bound to the owned profile');
  const listener = execFileSync('lsof', ['-nP', `-iTCP:${cdpUrl.port}`, '-sTCP:LISTEN', '-Fp'], {
    encoding: 'utf8',
  });
  const listenerFields = listener.trim().split('\n');
  expect(listenerFields.every((field) => /^p\d+$/.test(field) || /^f\S+$/.test(field))).toBe(true);
  expect(listenerFields.filter((field) => field.startsWith('p'))).toEqual([`p${pid}`]);
  const beforeHash = cdHash();
  expect(beforeHash).toBe(required('BRIEF_WHATSAPP_SEND_EXPECTED_CDHASH'));
  expect(statSync(APPROVED_FILE).size).toBe(119);
  expect(createHash('sha256').update(readFileSync(APPROVED_FILE)).digest('hex')).toBe(APPROVED_SHA256);

  const accountKey = required('BRIEF_WHATSAPP_SEND_ACCOUNT_KEY');
  const ownJid = required('BRIEF_WHATSAPP_SEND_OWN_JID');
  const expectedSelfJid = required('BRIEF_WHATSAPP_SEND_SELF_JID');
  if (!/^\d+@s\.whatsapp\.net$/.test(ownJid) || expectedSelfJid !== ownJid)
    throw new Error('Recovery is approved only for the exact linked authorized self-chat');
  const batchId = required('BRIEF_WHATSAPP_RECOVERY_BATCH_ID');
  const textId = required('BRIEF_WHATSAPP_RECOVERY_TEXT_OPERATION_ID');
  const fileId = required('BRIEF_WHATSAPP_RECOVERY_FILE_OPERATION_ID');
  for (const id of [batchId, textId, fileId])
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      throw new Error('Recovery requires exact UUID batch and operation IDs');
  const account = readDb<{
    id: string;
    own_jid: string;
    own_lid: string | null;
    store_id: string;
    store_epoch: string;
    generation: number;
  }>(
    profile,
    `SELECT a.id,s.own_jid,s.own_lid,s.store_id,s.store_epoch,c.generation FROM source_accounts a
     JOIN whatsapp_stores s ON s.account_id=a.id AND s.link_state='linked'
     JOIN source_connections c ON c.account_id=a.id AND c.enabled=1 AND c.phase='idle'
     WHERE a.source='whatsapp' AND a.account_key=?`,
    accountKey,
  );
  expect(account).toHaveLength(1);
  expect(account[0]!.own_jid).toBe(ownJid);
  const batches = readDb<Batch>(
    profile,
    'SELECT account_id,account_jid,store_binding,target_jid,draft_revision,snapshot_json FROM whatsapp_send_batches WHERE id=?',
    batchId,
  );
  expect(batches).toHaveLength(1);
  const batch = batches[0]!;
  if (
    batch.account_id !== account[0]!.id ||
    batch.account_jid !== ownJid ||
    batch.store_binding !== account[0]!.store_epoch ||
    batch.target_jid !== expectedSelfJid
  )
    throw new Error('Held batch is not the exact approved linked self-chat');
  const snapshot = JSON.parse(batch.snapshot_json) as Snapshot;
  if (
    snapshot.accountId !== account[0]!.id ||
    snapshot.accountJid !== ownJid ||
    snapshot.accountGeneration !== account[0]!.generation ||
    snapshot.storeBinding !== batch.store_binding ||
    snapshot.targetJid !== expectedSelfJid ||
    snapshot.text !== BODY ||
    snapshot.quote !== null ||
    snapshot.mentions.length !== 0 ||
    snapshot.files.length !== 1
  )
    throw new Error('Held immutable send differs from the one approved text and file');
  const file = snapshot.files[0]!;
  if (
    file.sha256 !== APPROVED_SHA256 ||
    file.bytes !== 119 ||
    file.filename !== 'brief-whatsapp-test.txt' ||
    file.presentation !== 'document'
  )
    throw new Error('Held immutable file differs from the approved document');
  const heldFiles = readDb<{ digest: string; bytes: number; state: string; relative_path: string }>(
    profile,
    'SELECT digest,bytes,state,relative_path FROM chat_draft_files WHERE id=? AND draft_id=?',
    file.id,
    snapshot.draftId,
  );
  expect(heldFiles).toHaveLength(1);
  expect(heldFiles[0]).toMatchObject({ digest: APPROVED_SHA256, bytes: 119, state: 'ready' });
  const fileRoot = realpathSync(join(profile, 'chat-draft-files'));
  const heldCopy = realpathSync(join(fileRoot, heldFiles[0]!.relative_path));
  if (!heldCopy.startsWith(`${fileRoot}${sep}`)) throw new Error('Held file escaped owned private root');
  expect(createHash('sha256').update(readFileSync(heldCopy)).digest('hex')).toBe(APPROVED_SHA256);

  const operations = () =>
    readDb<Operation>(
      profile,
      `SELECT id,kind,state,native_message_id,request_digest,part_index
       FROM whatsapp_send_operations WHERE batch_id=? ORDER BY part_index`,
      batchId,
    );
  const initial = operations();
  expect(initial.map((part) => [part.id, part.kind])).toEqual([
    [textId, 'text'],
    [fileId, 'file'],
  ]);
  if (!['uncertain', 'sent'].includes(initial[0]!.state) || initial[1]!.state !== 'prepared')
    throw new Error('Only the original held text and untouched prepared file may be recovered');
  const authorizationCount = () =>
    readDb<{ n: number }>(
      profile,
      `SELECT COUNT(*) AS n FROM whatsapp_send_authorizations a
       JOIN whatsapp_send_operations o ON o.id=a.operation_id WHERE o.batch_id=?`,
      batchId,
    )[0]!.n;
  const originalAuthorizationCount = authorizationCount();
  const fileAuthorizations = () =>
    readDb<{ id: string; ordinal: number; state: string; claimed_at: number | null; outcome_json: string | null }>(
      profile,
      `SELECT id,ordinal,state,claimed_at,outcome_json FROM whatsapp_send_authorizations
       WHERE operation_id=? ORDER BY ordinal`,
      fileId,
    );
  const originalFileAuthorizations = fileAuthorizations();
  expect(originalFileAuthorizations).toHaveLength(1);
  expect(originalFileAuthorizations[0]).toMatchObject({ ordinal: 1, state: 'prepared', claimed_at: null });
  const receiptCount = (operationId: string) =>
    readDb<{ n: number }>(
      profile,
      'SELECT COUNT(*) AS n FROM whatsapp_send_receipts WHERE operation_id=?',
      operationId,
    )[0]!.n;
  const wireRequests = (operationId: string) =>
    readDb<{ authorization_id: string; request_digest: string }>(
      profile,
      'SELECT authorization_id,request_digest FROM whatsapp_send_wire_requests WHERE operation_id=?',
      operationId,
    );
  expect(receiptCount(textId)).toBe(1);
  expect(receiptCount(fileId)).toBe(0);
  const originalTextWire = wireRequests(textId);
  expect(originalTextWire).toHaveLength(1);
  expect(wireRequests(fileId)).toHaveLength(0);
  const textEvidence = () =>
    JSON.stringify({
      receipts: readDb(
        profile,
        `SELECT operation_id,receipt_json,native_envelope_json,received_at
         FROM whatsapp_send_receipts WHERE operation_id=?`,
        textId,
      ),
      authorizations: readDb(
        profile,
        `SELECT id,operation_id,ordinal,state,created_at,claimed_at,outcome_json
         FROM whatsapp_send_authorizations WHERE operation_id=? ORDER BY ordinal`,
        textId,
      ),
    });
  const originalTextEvidence = textEvidence();
  const originalTextAuthorizations = readDb<{ ordinal: number; state: string }>(
    profile,
    'SELECT ordinal,state FROM whatsapp_send_authorizations WHERE operation_id=? ORDER BY ordinal',
    textId,
  );
  expect(originalTextAuthorizations).toEqual([{ ordinal: 1, state: 'settled' }]);
  expect(fileAuthorizations()).toEqual(originalFileAuthorizations);
  const receipt = readDb<{ native_envelope_json: string }>(
    profile,
    'SELECT native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?',
    textId,
  );
  const envelope = JSON.parse(receipt[0]!.native_envelope_json) as { chatJid?: string; senderJid?: string };
  const helperPath = realpathSync(required('BRIEF_WHATSAPP_SEND_WACLI_PATH'));
  expect(helperPath).toBe(realpathSync(required('BRIEF_WACLI_BINARY')));
  const helper = new WacliClient({
    binaryPath: helperPath,
    storeDir: join(profile, 'whatsapp/stores', account[0]!.store_id),
    ownership: createWhatsappStoreOwnership(),
  });
  const linked = await helper.status(); // Read-only, helper-owned authenticated device identity.
  if (
    linked.authenticated !== true ||
    linked.linkedJid !== ownJid ||
    !linked.linkedLid ||
    linked.linkedLid !== envelope.chatJid ||
    envelope.senderJid?.replace(/:[0-9]+@lid$/, '@lid') !== linked.linkedLid ||
    (account[0]!.own_lid !== null && account[0]!.own_lid !== linked.linkedLid)
  )
    throw new Error('Authenticated own PN/LID does not independently match held native text receipt');
  const textNative = await helper.operationStatus({
    protocolVersion: BRIEF_SEND_PROTOCOL_VERSION,
    operationId: textId,
    accountJid: ownJid,
    storeBinding: batch.store_binding,
  });
  if (
    textNative.state !== 'acknowledged' ||
    !textNative.nativeId ||
    textNative.requestDigest !== originalTextWire[0]!.request_digest
  )
    throw new Error('Held text has no exact acknowledged helper evidence');
  if (initial[0]!.state === 'sent' && initial[0]!.native_message_id !== textNative.nativeId)
    throw new Error('Startup recovery settled a different native text ID');
  const browser = await chromium.connectOverCDP(cdpUrl.toString());
  try {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith('http://localhost:'));
    if (!page) throw new Error('Owned Brief-Dev renderer is unavailable through CDP');
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'whatsapp', accountId: account[0]!.id, nativeConversationId: expectedSelfJid }),
    );
    await expect(page.getByText(required('BRIEF_WHATSAPP_SEND_SELF_LABEL'), { exact: true }).first()).toBeVisible();
    const status = page.locator('.chat-send-status__batch');
    await expect(status).toHaveCount(1);
    await expect(status).toContainText(`Saved send · revision ${batch.draft_revision}`);
    await expect(status).toContainText('File · Ready');
    if (initial[0]!.state === 'uncertain') {
      await expect(status).toContainText('Text · Delivery uncertain');
      await expect(status.getByRole('button', { name: 'Send remaining parts' })).toBeDisabled();
      await status.getByRole('button', { name: 'Check text delivery' }).click(); // Read-only exact Check.
    } else {
      await expect(status).toContainText('Text · Sent'); // Safe startup read-only recovery already completed.
    }
    await expect.poll(() => operations().map((part) => part.state), { timeout: 120_000 }).toEqual(['sent', 'prepared']);
    expect(authorizationCount()).toBe(originalAuthorizationCount);
    expect(fileAuthorizations()).toEqual(originalFileAuthorizations);
    expect(receiptCount(textId)).toBe(1);
    expect(receiptCount(fileId)).toBe(0);
    if (textEvidence() !== originalTextEvidence)
      throw new Error('Original text receipt or authorization bytes changed during read-only recovery');
    const recovered = operations();
    expect(recovered.map((part) => part.request_digest)).toEqual(initial.map((part) => part.request_digest));
    expect(wireRequests(textId)).toEqual(originalTextWire);
    expect(wireRequests(fileId)).toHaveLength(0);
    if (recovered[0]!.native_message_id !== textNative.nativeId)
      throw new Error('Check settled a different native text ID');
    const currentIdentity = readDb<{ own_lid: string | null }>(
      profile,
      'SELECT own_lid FROM whatsapp_stores WHERE account_id=? AND link_state=?',
      account[0]!.id,
      'linked',
    );
    expect(currentIdentity).toHaveLength(1);
    expect(currentIdentity[0]!.own_lid).toBe(linked.linkedLid);
    await expect
      .poll(
        () =>
          readDb(
            profile,
            'SELECT message_id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND message_id=? AND body=? AND direction=?',
            account[0]!.id,
            expectedSelfJid,
            textNative.nativeId,
            BODY,
            'outgoing',
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    await expect(status).toContainText('Text · Sent');
    await expect(status).toContainText('File · Ready');
    await expect(status.getByRole('button', { name: 'Send remaining parts' })).toBeEnabled();
    // Check never authorizes the prepared file. This distinct click is the
    // only provider-write action in recovery QA; text is never re-sent.
    await status.getByRole('button', { name: 'Send remaining parts' }).click();
    await expect.poll(() => operations().map((part) => part.state), { timeout: 120_000 }).toEqual(['sent', 'sent']);
    const finished = operations();
    expect(finished.map((part) => part.request_digest)).toEqual(initial.map((part) => part.request_digest));
    expect(wireRequests(textId)).toEqual(originalTextWire);
    const fileWire = wireRequests(fileId);
    expect(fileWire).toHaveLength(1);
    const completedFileAuthorizations = fileAuthorizations();
    expect(completedFileAuthorizations).toHaveLength(originalFileAuthorizations.length + 1);
    expect(completedFileAuthorizations[0]).toMatchObject({
      id: originalFileAuthorizations[0]!.id,
      ordinal: 1,
      state: 'settled',
      claimed_at: null,
    });
    expect(JSON.parse(completedFileAuthorizations[0]!.outcome_json ?? '{}').state).toBe('superseded');
    expect(completedFileAuthorizations[1]).toMatchObject({ ordinal: 2, state: 'settled' });
    expect(completedFileAuthorizations[1]!.id).not.toBe(originalFileAuthorizations[0]!.id);
    expect(completedFileAuthorizations[1]!.claimed_at).not.toBeNull();
    expect(JSON.parse(completedFileAuthorizations[1]!.outcome_json ?? '{}').state).toBe('sent');
    expect(fileWire[0]!.authorization_id).toBe(completedFileAuthorizations[1]!.id);
    if (finished[0]!.native_message_id !== textNative.nativeId || !finished[1]!.native_message_id)
      throw new Error('Recovery changed original text evidence or lacks a native file ID');
    expect(receiptCount(textId)).toBe(1);
    expect(receiptCount(fileId)).toBe(1);
    if (textEvidence() !== originalTextEvidence)
      throw new Error('Original text receipt or authorization bytes changed during file-only Send remaining');
    const textAgain = await helper.operationStatus({
      protocolVersion: BRIEF_SEND_PROTOCOL_VERSION,
      operationId: textId,
      accountJid: ownJid,
      storeBinding: batch.store_binding,
    });
    const fileNative = await helper.operationStatus({
      protocolVersion: BRIEF_SEND_PROTOCOL_VERSION,
      operationId: fileId,
      accountJid: ownJid,
      storeBinding: batch.store_binding,
    });
    if (
      textAgain.state !== 'acknowledged' ||
      textAgain.nativeId !== textNative.nativeId ||
      textAgain.requestDigest !== originalTextWire[0]!.request_digest ||
      fileNative.state !== 'acknowledged' ||
      fileNative.nativeId !== finished[1]!.native_message_id ||
      fileNative.requestDigest !== fileWire[0]!.request_digest
    )
      throw new Error('Recovery native operation evidence differs from the immutable approved batch');
    expect(authorizationCount()).toBe(originalAuthorizationCount + 1);
    await expect
      .poll(
        () =>
          readDb(
            profile,
            'SELECT message_id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND message_id=?',
            account[0]!.id,
            expectedSelfJid,
            fileNative.nativeId,
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    expect(cdHash()).toBe(beforeHash);
  } finally {
    await browser.close(); // Leave the owned linked app and profile intact.
  }
});
