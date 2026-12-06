/**
 * Opt-in only. The operator starts `npm run dev` on an owned temporary profile,
 * prepares the exact draft/files, and supplies a separately reviewed approval
 * JSON. Fresh dispatch consumes one approval once. Existing-batch verification
 * only reads the journal and native history; neither mode retries a send.
 */
import { test, expect, chromium } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { ImsgClient } from '../src/connectors/imessage/imsg-client';
import { validateImsgChats, validateImsgMessages } from '../src/connectors/imessage/source-mapper';

const enabled = process.env.BRIEF_IMESSAGE_SEND_QA === '1';
const approvalSchema = z
  .object({
    approved: z.literal(true),
    recipientApproved: z.literal(true),
    accountId: z.string().min(1),
    draftId: z.string().min(1),
    revision: z.number().int().positive(),
    address: z.string().min(1),
    service: z.enum(['imessage', 'sms']),
    body: z.string(),
    files: z
      .array(
        z
          .object({
            id: z.string().min(1),
            filename: z.string(),
            bytes: z.number().int().nonnegative(),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .max(20),
    expectedParts: z.number().int().min(1).max(21),
  })
  .strict();
const nativeEvidenceSchema = z
  .object({
    reviewedNativeHistory: z.literal(true),
    batchId: z.string().uuid(),
    chatId: z.number().int().positive(),
    chatGuid: z.string().min(1),
    parts: z.array(
      z
        .object({
          partId: z.string().uuid(),
          partIndex: z.number().int().nonnegative(),
          nativeGuid: z.string().min(1),
          nativeRowId: z.number().int().positive(),
        })
        .strict(),
    ),
  })
  .strict();
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for approved live Messages acceptance`);
  return value;
}
function cdHash(): string {
  const result = spawnSync(
    'codesign',
    ['-dvvv', join(homedir(), 'Library/Application Support/Brief-Dev/Brief-Dev.app')],
    { encoding: 'utf8' },
  );
  const hash = /CDHash=([a-f0-9]+)/.exec(`${result.stdout}${result.stderr}`)?.[1];
  if (result.status !== 0 || !hash) throw new Error('Cannot inspect shared bundle signature');
  return hash;
}
async function verifyExistingBatch(
  db: Database.Database,
  approval: z.infer<typeof approvalSchema>,
  batchId: string,
): Promise<void> {
  const evidence = nativeEvidenceSchema.parse(
    JSON.parse(readFileSync(required('BRIEF_IMESSAGE_SEND_NATIVE_EVIDENCE'), 'utf8')),
  );
  expect(evidence.batchId).toBe(batchId);
  const batch = db
    .prepare(
      'SELECT id,account_id,draft_id,draft_revision,store_identity,snapshot_json,snapshot_digest,body_digest,created_at FROM imessage_send_batches WHERE id=?',
    )
    .get(batchId) as
    | {
        id: string;
        account_id: string;
        draft_id: string;
        draft_revision: number;
        store_identity: string;
        snapshot_json: string;
        snapshot_digest: string;
        body_digest: string;
        created_at: number;
      }
    | undefined;
  expect(batch).toBeDefined();
  expect(batch).toMatchObject({
    account_id: approval.accountId,
    draft_id: approval.draftId,
    draft_revision: approval.revision,
  });
  expect(createHash('sha256').update(batch!.snapshot_json).digest('hex')).toBe(batch!.snapshot_digest);
  expect(createHash('sha256').update(approval.body).digest('hex')).toBe(batch!.body_digest);
  const snapshot = JSON.parse(batch!.snapshot_json) as Record<string, unknown>;
  expect(snapshot).toMatchObject({
    accountId: approval.accountId,
    draftId: approval.draftId,
    revision: approval.revision,
    target: { kind: 'direct', address: approval.address },
    service: approval.service,
    body: approval.body,
    files: approval.files,
    storeIdentity: batch!.store_identity,
  });
  const parts = db
    .prepare(
      'SELECT id,part_index,kind,part_json,state,native_guid,native_row_id,predecessor_id FROM imessage_send_parts WHERE batch_id=? ORDER BY part_index',
    )
    .all(batchId) as Array<{
    id: string;
    part_index: number;
    kind: string;
    part_json: string;
    state: string;
    native_guid: string | null;
    native_row_id: number | null;
    predecessor_id: string | null;
  }>;
  expect(parts).toHaveLength(approval.expectedParts);
  expect(evidence.parts).toHaveLength(parts.length);
  expect(new Set(evidence.parts.map((part) => part.nativeGuid)).size).toBe(parts.length);
  const claimedAtByPart: number[] = [];
  for (const [index, part] of parts.entries()) {
    const expectedKind = index === 0 && approval.body.trim() ? 'text' : 'file';
    const expectedFile = approval.files[index - (approval.body.trim() ? 1 : 0)];
    expect(part.part_index).toBe(index);
    expect(part.kind).toBe(expectedKind);
    expect(part.predecessor_id).toBeNull();
    expect(['accepted', 'observed']).toContain(part.state);
    expect(JSON.parse(part.part_json)).toEqual(
      expectedKind === 'text' ? { text: approval.body, file: null } : { text: null, file: expectedFile },
    );
    const authorization = db
      .prepare('SELECT state,claimed_at FROM imessage_send_authorizations WHERE part_id=?')
      .all(part.id) as Array<{ state: string; claimed_at: number | null }>;
    expect(authorization).toHaveLength(1);
    expect(authorization[0]).toMatchObject({ state: 'settled' });
    const claimedAt = authorization[0]?.claimed_at;
    if (claimedAt === null || claimedAt === undefined) throw new Error(`Part ${index} was not claimed`);
    expect(claimedAt).toBeGreaterThanOrEqual(batch!.created_at);
    claimedAtByPart.push(claimedAt);
    const reviewed = evidence.parts[index];
    expect(reviewed).toMatchObject({ partId: part.id, partIndex: index });
    if (part.native_guid !== null) expect(part.native_guid).toBe(reviewed?.nativeGuid);
    if (part.native_row_id !== null) expect(part.native_row_id).toBe(reviewed?.nativeRowId);
  }
  const nativeDbPath = join(homedir(), 'Library/Messages/chat.db');
  const stat = statSync(nativeDbPath);
  expect(batch!.store_identity).toBe(`store:${nativeDbPath}:${stat.dev}:${stat.ino}`);
  const nativeDb = new Database(nativeDbPath, { readonly: true, fileMustExist: true });
  const client = new ImsgClient({
    binaryPath: join(process.cwd(), 'resources/imsg/imsg'),
    dbPath: nativeDbPath,
    capabilities: ['read'],
    respawn: false,
    requestTimeoutMs: 60_000,
  });
  try {
    const chats = validateImsgChats(await client.request('chats.list', { limit: 100_000 }));
    const chat = chats.find((candidate) => candidate.id === evidence.chatId);
    expect(chat).toMatchObject({
      guid: evidence.chatGuid,
      identifier: approval.address,
      isGroup: false,
    });
    const history = validateImsgMessages(
      await client.request('messages.history', {
        chat_id: evidence.chatId,
        start: new Date(batch!.created_at).toISOString(),
        end: new Date(Math.max(...claimedAtByPart) + 5 * 60_000 + 1_000).toISOString(),
        limit: 50,
        attachments: true,
      }),
      evidence.chatId,
    );
    const nativeStatuses: Array<{
      partIndex: number;
      service: string;
      error: number;
      isSent: number;
      isDelivered: number;
    }> = [];
    for (const [index, reviewed] of evidence.parts.entries()) {
      const message = history.find(
        (candidate) => candidate.guid === reviewed.nativeGuid && candidate.id === reviewed.nativeRowId,
      );
      expect(message, `Exact native history missing for part ${index}; do not resend`).toBeDefined();
      if (!message) throw new Error(`Exact native history missing for part ${index}; do not resend`);
      expect(message).toMatchObject({
        chatGuid: evidence.chatGuid,
        chatIdentifier: approval.address,
        isFromMe: true,
      });
      const claimedAt = claimedAtByPart[index]!;
      expect(message.createdAt).toBeGreaterThanOrEqual(batch!.created_at);
      expect(message.createdAt).toBeGreaterThanOrEqual(claimedAt);
      expect(message.createdAt).toBeLessThanOrEqual(claimedAt + 5 * 60_000);
      const nativeRow = nativeDb
        .prepare(
          `SELECT m.service,m.error,m.is_sent isSent,m.is_delivered isDelivered,m.is_from_me isFromMe
           FROM message m JOIN chat_message_join j ON j.message_id=m.ROWID
           WHERE m.ROWID=? AND m.guid=? AND j.chat_id=?`,
        )
        .get(reviewed.nativeRowId, reviewed.nativeGuid, evidence.chatId) as
        { service: string; error: number; isSent: number; isDelivered: number; isFromMe: number } | undefined;
      expect(nativeRow, `Exact native store row missing for part ${index}`).toBeDefined();
      expect(nativeRow?.isFromMe).toBe(1);
      expect(nativeRow?.service.toLowerCase()).toBe(approval.service);
      nativeStatuses.push({
        partIndex: index,
        service: nativeRow!.service,
        error: nativeRow!.error,
        isSent: nativeRow!.isSent,
        isDelivered: nativeRow!.isDelivered,
      });
      if (index === 0 && approval.body.trim()) {
        expect(message.text).toBe(approval.body);
        expect(message.attachments).toHaveLength(0);
        continue;
      }
      const file = approval.files[index - (approval.body.trim() ? 1 : 0)];
      if (!file) throw new Error(`Approved file missing for part ${index}`);
      expect(['', '\uFFFC']).toContain(message.text);
      expect(message.attachments).toHaveLength(1);
      // Native transfer totals can differ from local bytes; verify actual size and hash below.
      const attachments = message.attachments.filter(
        (attachment) =>
          attachment.transferName === file.filename && !attachment.missing && Boolean(attachment.originalPath),
      );
      expect(attachments, `Exact native file proof missing for part ${index}; do not resend`).toHaveLength(1);
      const handle = await open(attachments![0]!.originalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const fileStat = await handle.stat();
        expect(fileStat.isFile()).toBe(true);
        expect(fileStat.size).toBe(file.bytes);
        const hash = createHash('sha256');
        for await (const chunk of handle.createReadStream()) hash.update(chunk);
        expect(hash.digest('hex')).toBe(file.sha256);
      } finally {
        await handle.close();
      }
    }
    await test.info().attach('Existing Messages batch verification', {
      body: JSON.stringify({
        batchId,
        service: approval.service,
        acceptedParts: parts.filter((part) => part.state === 'accepted').length,
        journalObservedParts: parts.filter((part) => part.state === 'observed').length,
        exactNativeHistoryParts: evidence.parts.length,
        nativeStatuses,
      }),
      contentType: 'application/json',
    });
  } finally {
    try {
      await client.kill();
    } finally {
      nativeDb.close();
    }
  }
}
test.skip(!enabled, 'Requires exact human approval and BRIEF_IMESSAGE_SEND_QA=1');
test.skip(process.platform !== 'darwin', 'macOS only');
test('one approved recipient draft dispatches once or verifies its existing batch without resending', async () => {
  test.setTimeout(10 * 60_000);
  const profile = realpathSync(required('BRIEF_IMESSAGE_SEND_PROFILE'));
  const tempRoot = realpathSync(tmpdir());
  if (!profile.startsWith(`${tempRoot}${sep}`) || !profile.split(sep).at(-1)?.startsWith('brief-imessage-real-'))
    throw new Error('Use an owned brief-imessage-real-* profile under the OS temporary directory');
  if (process.env.BRIEF_IMESSAGE_FIXTURE) throw new Error('Live acceptance must not use a fixture');
  const approval = approvalSchema.parse(JSON.parse(readFileSync(required('BRIEF_IMESSAGE_SEND_APPROVAL'), 'utf8')));
  expect(approval.expectedParts).toBe((approval.body.trim() ? 1 : 0) + approval.files.length);
  const beforeHash = cdHash();
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  const existingBatchId = process.env.BRIEF_IMESSAGE_SEND_VERIFY_BATCH;
  if (existingBatchId) {
    try {
      await verifyExistingBatch(db, approval, existingBatchId);
    } finally {
      db.close();
      expect(cdHash()).toBe(beforeHash);
    }
    return;
  }
  const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Missing isolated debugging port');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  try {
    const pages = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter((candidate) => {
        const url = new URL(candidate.url());
        return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/';
      });
    if (pages.length !== 1) throw new Error('Unique owned Brief window unavailable');
    const page = pages[0];
    await page.waitForFunction(() => Boolean(window.brief));
    // Refuse an earlier dispatch even when the origin draft was discarded.
    expect(
      db
        .prepare('SELECT id FROM imessage_send_batches WHERE account_id=? AND draft_id=? AND draft_revision=?')
        .all(approval.accountId, approval.draftId, approval.revision),
    ).toHaveLength(0);
    const draft = await page.evaluate((id) => window.brief.chatDraft(id), approval.draftId);
    expect(draft).not.toBeNull();
    expect(draft?.source).toBe('imessage');
    expect(draft?.accountId).toBe(approval.accountId);
    expect(draft?.revision).toBe(approval.revision);
    expect(draft?.body).toBe(approval.body);
    expect(draft?.parentId).toBeNull();
    expect(draft?.imessagePreparation).toMatchObject({
      version: 1,
      draftRevision: approval.revision,
      target: { kind: 'direct', address: approval.address },
      service: approval.service,
      directApproved: true,
    });
    const fileMetadata = db.prepare(
      'SELECT id,filename,bytes,digest sha256 FROM chat_draft_files WHERE draft_id=? AND id=?',
    );
    const files = draft!.files.map((file) => fileMetadata.get(approval.draftId, file.id));
    expect(files).toEqual(approval.files);
    // The sole provider write: this exact saved revision, once, with no retry.
    const batch = await page.evaluate(
      (a) =>
        window.brief.imessageSendAction({
          action: 'accept',
          expectedService: a.service,
          draftId: a.draftId,
          revision: a.revision,
          requestId: `live-approved-${a.draftId}-${a.revision}`,
        }),
      approval,
    );
    expect(batch?.parts).toHaveLength(approval.expectedParts);
    expect(batch?.parts.every((part) => part.state === 'accepted' || part.state === 'observed')).toBe(true);
    expect(
      db
        .prepare(
          'SELECT count(*) n FROM imessage_send_authorizations a JOIN imessage_send_parts p ON p.id=a.part_id WHERE p.batch_id=? AND a.claimed_at IS NOT NULL',
        )
        .get(batch!.id),
    ).toEqual({ n: approval.expectedParts });
    // Ordinary acquisition alone supplies native evidence. A receipt lacking an
    // exact native identity needs manual acceptance evidence, never fuzzy linking.
    await page.evaluate(() => window.brief.connectConnector('imessage', { backfillDays: 90 }));
    for (const part of batch!.parts) {
      if (!part.nativeGuid) continue;
      await page.evaluate((input) => window.brief.imessageSendAction({ action: 'check', ...input }), {
        accountId: approval.accountId,
        batchId: batch!.id,
        partId: part.id,
      });
    }
    const observed = await page.evaluate((input) => window.brief.imessageBatch(input.accountId, input.batchId), {
      accountId: approval.accountId,
      batchId: batch!.id,
    });
    await test.info().attach('Messages acceptance summary', {
      body: JSON.stringify({
        service: approval.service,
        parts: approval.expectedParts,
        accepted: batch!.parts.filter((p) => p.state === 'accepted' || p.state === 'observed').length,
        observed: observed?.parts.filter((p) => p.state === 'observed').length,
        cdHashUnchanged: cdHash() === beforeHash,
      }),
      contentType: 'application/json',
    });
    expect(
      observed?.parts.every((part) => part.state === 'observed'),
      'Exact native observation missing: record manual Messages evidence; do not resend',
    ).toBe(true);
  } finally {
    db.close();
    await browser.close();
    expect(cdHash()).toBe(beforeHash);
  }
});
