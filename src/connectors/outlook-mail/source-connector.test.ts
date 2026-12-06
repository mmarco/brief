import { beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { outlookMailRepository } from '../../db/outlook-mail/outlookMail';
import { applyOutlookFolderTree, outlookFolders, saveOutlookDeltaLink } from '../../db/outlook-mail/outlookMailFolders';
import { runSourceStream } from '../../index/sourceStream';
import { OUTLOOK_MAIL_STREAM, OutlookMailSourceConnector, type OutlookMailCheckpoint } from './source-connector';
import { fakeGraph, fakeMailbox, type FakeMailbox } from './testing/fakeGraph';
import { OutlookGraphError, type OutlookMailGraph } from './graph-client';

const NOW = Date.UTC(2026, 9, 13);
let db: Db;
let account: { id: string; generation: number };
let box: FakeMailbox;
beforeEach(() => {
  db = open(':memory:');
  const a = ensureSourceAccount(db, 'outlook-mail', '9188040d-6c67-4c5b-b112-36a304b66dad:me@outlook.com');
  account = { id: a.id, generation: setSourceEnabled(db, a.id, true).generation };
  box = fakeMailbox(); // Inbox, Sent Items, Drafts, Archive, Clients (under Inbox), Junk Email, Deleted Items; see fakeGraph.ts
});
interface RunOptions {
  days?: number;
  wrap?: (g: OutlookMailGraph) => OutlookMailGraph;
  /** Committed pages before the run yields (a scheduled check's budget). */
  budget?: number;
  /** Every accepted envelope's checkpoint, as committed. */
  seen?: (cp: OutlookMailCheckpoint) => void;
  /** The verification lists' cap (a test seam; 500 in production). */
  maxVerifyIds?: number;
}
async function run({ days = 365, wrap = (g) => g, budget, seen, maxVerifyIds }: RunOptions = {}): Promise<{
  yielded: boolean;
}> {
  const r = await runSourceStream({
    ...(budget === undefined ? {} : { maxCommittedPages: budget }),
    db,
    account,
    stream: OUTLOOK_MAIL_STREAM,
    repositories: { 'outlook-mail': outlookMailRepository },
    limits: { records: 2000, bytes: 32 * 1024 * 1024 },
    staleCode: 'stale-outlook-mail-request',
    signal: new AbortController().signal,
    consumesBudget: (_e, i) => i > 1,
    afterAccept: async (e) => {
      const cp = e.checkpoint as unknown as OutlookMailCheckpoint;
      seen?.(cp);
      if (cp?.saved) saveOutlookDeltaLink(db, account.id, cp.saved.folderId, cp.saved.deltaLink);
    },
    connector: (operationId) =>
      new OutlookMailSourceConnector({
        graph: wrap(fakeGraph(box)),
        accountId: account.id,
        accountKey: 'k',
        address: 'me@outlook.com',
        generation: account.generation,
        operationId,
        days,
        workDomains: [],
        now: () => NOW,
        ...(maxVerifyIds === undefined ? {} : { maxVerifyIds }),
        ports: {
          progress: () => ({
            checkpoint: sourceCheckpoint(db, account.id, OUTLOOK_MAIL_STREAM),
            sequence: getSourceConnection(db, account.id).last_sequence,
          }),
          retained: (ids) =>
            new Set(
              [...readSourceRecords(db, account.id, ids).values()]
                .filter((r) => r.state === 'live')
                .map((r) => r.native_key),
            ),
          retainedPage: (after, limit) =>
            outlookMailRepository
              .enumerateScope(db, account.id, { kind: 'account' }, after, limit)
              .map((r) => ({ id: r.id, nativeKey: r.native_key })),
          applyTree: (folders) => applyOutlookFolderTree(db, account.id, folders),
        },
      }),
  });
  return { yielded: r.yielded };
}
const live = (): string[] =>
  (
    db.prepare("SELECT native_key FROM source_records WHERE state='live' ORDER BY native_key").all() as Array<{
      native_key: string;
    }>
  ).map((r) => r.native_key);
const held = (id: string): number | undefined =>
  (
    db
      .prepare(
        'SELECT m.held FROM outlook_mail_messages m JOIN source_records r ON r.id=m.record_id WHERE r.native_key=?',
      )
      .get(id) as { held: number } | undefined
  )?.held;
const checkpoint = (): OutlookMailCheckpoint =>
  sourceCheckpoint(db, account.id, OUTLOOK_MAIL_STREAM) as unknown as OutlookMailCheckpoint;

describe('OutlookMailSourceConnector', () => {
  it('first walk: every held folder within the window, never Junk or Deleted Items', async () => {
    box.add('inbox', 'in-1', NOW - 86_400_000);
    box.add('clients', 'cl-1', NOW - 86_400_000);
    box.add('sentitems', 'sent-1', NOW - 86_400_000);
    box.add('junkemail', 'junk-1', NOW - 86_400_000);
    box.add('deleteditems', 'del-1', NOW - 86_400_000);
    box.add('inbox', 'old-1', NOW - 400 * 86_400_000);
    await run();
    expect(live()).toEqual(['cl-1', 'in-1', 'sent-1']);
    expect(box.calls.some((c) => c.includes('junk'))).toBe(false);
  });
  it('a new folder is walked on the next check', async () => {
    await run();
    box.addFolder({ id: 'projects', parentFolderId: null, displayName: 'Projects' });
    box.add('projects', 'p-1', NOW - 1000);
    await run();
    expect(live()).toContain('p-1');
  });
  it('a wider window re-walks every folder from its new lower bound, ignoring stored links', async () => {
    box.add('inbox', 'in-1', NOW - 86_400_000);
    box.add('clients', 'old-1', NOW - 200 * 86_400_000);
    await run({ days: 90 });
    expect(live()).toEqual(['in-1']);
    await run({ days: 365 });
    expect(live()).toEqual(['in-1', 'old-1']);
    expect(checkpoint()).toMatchObject({ days: 365, phase: 'done', rewalkAll: false });
  });
  it('a window change verifies every retained message after its re-walk, so a removal in the gap is applied', async () => {
    box.add('inbox', 'moved-1', NOW - 86_400_000);
    box.add('inbox', 'gone-1', NOW - 86_400_000);
    box.add('inbox', 'kept-1', NOW - 86_400_000);
    await run({ days: 90 });
    expect(live()).toEqual(['gone-1', 'kept-1', 'moved-1']);
    box.move('moved-1', 'deleteditems');
    box.destroy('gone-1');
    await run({ days: 365 });
    // A link-less walk lists only what exists in the held folders; the verify pass finds the move and the deletion.
    expect(live()).toEqual(['kept-1', 'moved-1']);
    expect(held('moved-1')).toBe(0);
    expect(held('kept-1')).toBe(1);
  });
  it('a window change carries the waiting verifications into its own verify pass', async () => {
    box.add('inbox', 'new-1', NOW - 1000);
    box.failMessages.add('new-1');
    await run({ days: 90 });
    expect(checkpoint().verifyLater).toEqual(['new-1']);
    box.failMessages.delete('new-1');
    const seen: OutlookMailCheckpoint[] = [];
    await run({ days: 365, seen: (cp) => seen.push(cp) });
    expect(seen[0]).toMatchObject({ days: 365, recovering: true, rewalkAll: true, verifyPending: ['new-1'] });
    expect(seen.some((cp) => cp.phase === 'verify')).toBe(true);
    expect(live()).toEqual(['new-1']);
    expect(checkpoint()).toMatchObject({ phase: 'done', verifyPending: [], verifyLater: [], recovering: false });
  });
  it('interrupted first walk resumes after its last committed page with no duplicate', async () => {
    box.pageSize = 2;
    for (let i = 0; i < 7; i++) box.add('inbox', `m-${i}`, NOW - i * 1000);
    box.expireTokenAfterCalls = 6;
    await expect(run()).rejects.toMatchObject({ code: 'outlook-mail-token-expired' });
    const partial = live().length;
    expect(partial).toBeGreaterThan(0);
    box.expireTokenAfterCalls = null;
    await run();
    expect(live()).toHaveLength(7);
    expect(db.prepare('SELECT max(revision) r FROM source_records').get()).toEqual({ r: 1 });
  });
  it('a message moved to Deleted Items is kept and hidden; moved back it is shown again, one identity', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    const id = readSourceRecords(db, account.id, ['m-1']).get('m-1')!.id;
    box.move('m-1', 'deleteditems');
    await run();
    expect(held('m-1')).toBe(0);
    expect(readSourceRecords(db, account.id, ['m-1']).get('m-1')).toMatchObject({ id, state: 'live' });
    box.move('m-1', 'inbox');
    await run();
    expect(held('m-1')).toBe(1);
    expect(readSourceRecords(db, account.id, ['m-1']).get('m-1')!.id).toBe(id);
  });
  it('deletes only when Microsoft answers the message no longer exists', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.destroy('m-1');
    await run();
    expect(live()).toEqual([]);
  });
  it('a failed verification changes nothing and is retried on a later check', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.destroy('m-1');
    box.failMessages.add('m-1');
    await run();
    expect(live()).toEqual(['m-1']);
    box.failMessages.delete('m-1');
    await run();
    expect(live()).toEqual([]);
  });
  it('an expired change point re-walks the folder, then verifies, deleting nothing by itself', async () => {
    box.add('archive', 'a-1', NOW - 1000);
    box.add('archive', 'a-2', NOW - 2000);
    await run();
    box.expiredFolders.add(box.wellKnown.archive!);
    box.forgetSilently('a-2'); // gone from the walk, but message('a-2') still answers: not proof
    box.calls.length = 0;
    await run();
    expect(live()).toEqual(['a-1', 'a-2']);
    // The re-walk listed Archive from scratch, and the verify pass read a-2, which the re-walk no longer lists.
    expect(box.calls).toContain(`messageDelta ${box.wellKnown.archive!} start`);
    expect(box.calls).toContain('message a-2');
    expect(checkpoint()).toMatchObject({ phase: 'done', recovering: false, rewalk: null, restarts: 0 });
  });
  it('a walk with nothing changed adds no revision', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    await run();
    expect(db.prepare('SELECT revision FROM source_records').get()).toEqual({ revision: 1 });
  });
  it('refuses an account whose profile is someone else', async () => {
    box.me = { id: 'x', userPrincipalName: 'other@outlook.com', mail: 'other@outlook.com', proxyAddresses: [] };
    await expect(run()).rejects.toMatchObject({ code: 'outlook-mail-account-mismatch' });
  });

  // Rulings beyond the plan's tests: run-ending failures are never verifications, and the checkpoint stays bounded.
  it('a long pause from Microsoft ends the run; it is never a pending verification', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.destroy('m-1');
    const limited = (g: OutlookMailGraph): OutlookMailGraph => ({
      ...g,
      message: async () => {
        throw new OutlookGraphError('outlook-mail-rate-limited', 429, 120_000);
      },
      messageFolder: async () => {
        throw new OutlookGraphError('outlook-mail-rate-limited', 429, 120_000);
      },
    });
    await expect(run({ wrap: limited })).rejects.toMatchObject({ code: 'outlook-mail-rate-limited' });
    expect(live()).toEqual(['m-1']);
    expect(checkpoint().verifyPending).toEqual([]);
    // The page never committed, so Inbox's stored change point is unchanged and Graph reports the removal again.
    await run();
    expect(live()).toEqual([]);
  });
  it('a token Microsoft rejects before its expiry ends the run; it is never a pending verification (R1-I1)', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.destroy('m-1');
    const rejected = (g: OutlookMailGraph): OutlookMailGraph => ({
      ...g,
      message: async () => {
        throw new OutlookGraphError('outlook-mail-token-rejected', 401, null);
      },
      messageFolder: async () => {
        throw new OutlookGraphError('outlook-mail-token-rejected', 401, null);
      },
    });
    await expect(run({ wrap: rejected })).rejects.toMatchObject({ code: 'outlook-mail-token-rejected' });
    expect(live()).toEqual(['m-1']);
    expect(checkpoint().verifyPending).toEqual([]);
  });
  it('a network failure mid-page ends the run, so the page replays from its committed checkpoint (R1-M1)', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.destroy('m-1');
    const offline = (g: OutlookMailGraph): OutlookMailGraph => ({
      ...g,
      message: async () => {
        throw new OutlookGraphError('outlook-mail-unavailable', null, null);
      },
      messageFolder: async () => {
        throw new OutlookGraphError('outlook-mail-unavailable', null, null);
      },
    });
    await expect(run({ wrap: offline })).rejects.toMatchObject({ code: 'outlook-mail-unavailable', status: null });
    expect(live()).toEqual(['m-1']);
    expect(checkpoint().verifyPending).toEqual([]);
    await run();
    expect(live()).toEqual([]);
  });
  it("a server's 503 on one read is still that id's verification, not the run's end", async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.destroy('m-1');
    const flaky = (g: OutlookMailGraph): OutlookMailGraph => ({
      ...g,
      messageFolder: async () => {
        throw new OutlookGraphError('outlook-mail-unavailable', 503, null);
      },
    });
    await run({ wrap: flaky });
    expect(live()).toEqual(['m-1']);
    const cp = checkpoint();
    expect([...cp.verifyPending, ...cp.verifyLater]).toContain('m-1');
  });
  it('a folder that stopped being held before a resumed walk reached it is not walked', async () => {
    box.pageSize = 1;
    box.add('inbox', 'in-1', NOW - 1000);
    box.add('inbox', 'in-2', NOW - 2000);
    box.add('clients', 'cl-1', NOW - 1000);
    box.expireTokenAfterCalls = 5; // me, folders, wellKnownFolderIds, inbox page 1, message in-1
    await expect(run()).rejects.toMatchObject({ code: 'outlook-mail-token-expired' });
    box.expireTokenAfterCalls = null;
    box.folders.find((f) => f.id === 'clients')!.parentFolderId = box.wellKnown.deleteditems!;
    box.calls.length = 0;
    await run();
    expect(live()).toEqual(['in-1', 'in-2']);
    expect(box.calls.some((c) => c.startsWith('messageDelta clients'))).toBe(false);
  });
  it('verifications past the cap are dropped to a full verify pass, keeping the checkpoint small', async () => {
    box.pageSize = 600;
    const ids = Array.from(
      { length: 520 },
      (_, i) =>
        `AAMkAGVmMDEzMTM4LTZmYWUtNDdkNC1hMDZiLTU1OGY5OTZhYmY4OABGAAAAAAAiQ8W967B7TKBjgx9rVEURBwAiIsqMbYjsT5e-T7KzowPTAAAAAAEMAAAiIsqMbYjsT5e-${String(i).padStart(6, '0')}=`,
    );
    for (const id of ids) box.add('inbox', id, NOW - 1000);
    await run();
    expect(live()).toHaveLength(520);
    for (const id of ids) {
      box.destroy(id);
      box.failMessages.add(id);
    }
    await run();
    expect(live()).toHaveLength(520);
    const cp = checkpoint();
    expect(Buffer.byteLength(JSON.stringify(cp))).toBeLessThanOrEqual(65536);
    expect(cp.verifyLater.length).toBeLessThan(520);
    // The dropped ones are not forgotten: the next check re-walks every folder and verifies every retained message.
    expect(cp).toMatchObject({ recoverNext: true, rewalkAllNext: true });
    box.failMessages.clear();
    await run();
    expect(live()).toEqual([]);
  });

  it('every held folder expiring at once is recovered folder by folder, deleting nothing', async () => {
    box.add('inbox', 'in-1', NOW - 1000);
    box.add('sentitems', 'sent-1', NOW - 1000);
    box.add('drafts', 'dr-1', NOW - 1000);
    box.add('archive', 'a-1', NOW - 1000);
    box.add('clients', 'cl-1', NOW - 1000);
    await run();
    const heldIds = [
      box.wellKnown.inbox!,
      box.wellKnown.sentitems!,
      box.wellKnown.drafts!,
      box.wellKnown.archive!,
      'clients',
    ];
    for (const f of heldIds) box.expiredFolders.add(f);
    box.calls.length = 0;
    await run();
    for (const f of heldIds) expect(box.calls).toContain(`messageDelta ${f} start`);
    expect(live()).toEqual(['a-1', 'cl-1', 'dr-1', 'in-1', 'sent-1']);
    expect(checkpoint()).toMatchObject({ phase: 'done', restarts: 0, rewalk: null });
    // Each re-walk saved a fresh change point, so the next check reads changes again.
    box.expiredFolders.clear();
    box.calls.length = 0;
    await run();
    expect(box.calls.filter((c) => c.endsWith(' start'))).toEqual([]);
  });
  it('2,000 held folders: every committed checkpoint fits the envelope, and resumed walks visit them all', async () => {
    const ids = Array.from(
      { length: 2000 },
      (_, i) =>
        `AAMkAGVmMDEzMTM4LTZmYWUtNDdkNC1hMDZiLTU1OGY5OTZhYmY4OAAuAAAAAAAiQ8W967B7TKBjgx9rVEURAQAiIsqMbYjsT5e-T7KzowPTAAAAAAEMAAAiIsqMbYjsT5e-T7KzowPTAAA-${String(i).padStart(5, '0')}`,
    );
    for (const id of ids) box.addFolder({ id, parentFolderId: null, displayName: `F${id.slice(-5)}` });
    let largest = 0;
    let runs = 0;
    while (
      (await run({ budget: 400, seen: (cp) => (largest = Math.max(largest, Buffer.byteLength(JSON.stringify(cp)))) }))
        .yielded
    )
      runs++;
    expect(runs).toBeGreaterThan(3);
    expect(largest).toBeLessThanOrEqual(65536);
    const walked = new Set(box.calls.filter((c) => c.startsWith('messageDelta ')).map((c) => c.split(' ')[1]));
    for (const id of ids) expect(walked.has(id)).toBe(true);
    expect(checkpoint().phase).toBe('done');
  });
  it('an addition whose read fails is imported on the next check', async () => {
    await run();
    box.add('inbox', 'new-1', NOW - 1000);
    box.failMessages.add('new-1');
    await run();
    expect(live()).toEqual([]);
    // It waits with the verifications; the folder's change point still advanced.
    expect(checkpoint().verifyLater).toEqual(['new-1']);
    box.failMessages.delete('new-1');
    await run();
    expect(live()).toEqual(['new-1']);
  });
  it('an addition that fails on the first walk is imported by the next check', async () => {
    box.add('inbox', 'new-1', NOW - 1000);
    box.failMessages.add('new-1');
    await run();
    expect(live()).toEqual([]);
    box.failMessages.delete('new-1');
    await run();
    expect(live()).toEqual(['new-1']);
  });
  it('a removal of a message Brief never held reads only its folder, never its body', async () => {
    await run();
    box.add('inbox', 'x-1', NOW - 1000);
    box.move('x-1', 'junkemail');
    box.calls.length = 0;
    await run();
    expect(box.calls).toContain('messageFolder x-1');
    expect(box.calls).not.toContain('message x-1');
    expect(live()).toEqual([]);
  });
  it('a move between two held folders keeps one record, in its new folder', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    const before = readSourceRecords(db, account.id, ['m-1']).get('m-1')!;
    box.move('m-1', 'clients');
    await run();
    const after = readSourceRecords(db, account.id, ['m-1']).get('m-1')!;
    expect(after).toMatchObject({ id: before.id, state: 'live' });
    expect(live()).toEqual(['m-1']);
    expect(db.prepare('SELECT folder_id, held FROM outlook_mail_messages').all()).toEqual([
      { folder_id: 'clients', held: 1 },
    ]);
    expect(db.prepare('SELECT count(*) n FROM source_records').get()).toEqual({ n: 1 });
  });
  it('a delta page naming an id twice reads it once', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    await run();
    box.changes.get(box.wellKnown.inbox!)!.push({ id: 'm-1', removed: false }, { id: 'm-1', removed: false });
    box.calls.length = 0;
    await run();
    expect(box.calls.filter((c) => c === 'message m-1')).toHaveLength(1);
  });
  it('verifications dropped in a verify pass that yields and resumes still reach the next check', async () => {
    box.pageSize = 600;
    const ids = Array.from(
      { length: 520 },
      (_, i) =>
        `AAMkAGVmMDEzMTM4LTZmYWUtNDdkNC1hMDZiLTU1OGY5OTZhYmY4OABGAAAAAAAiQ8W967B7TKBjgx9rVEURBwAiIsqMbYjsT5e-T7KzowPTAAAAAAEMAAAiIsqMbYjsT5e-${String(i).padStart(6, '0')}=`,
    );
    for (const id of ids) box.add('inbox', id, NOW - 1000);
    await run();
    for (const id of ids) {
      box.destroy(id);
      box.failMessages.add(id);
    }
    // One page per slice; once a verify pass has dropped ids, Microsoft answers again for the rest of the check.
    for (;;) {
      const { yielded } = await run({ budget: 1 });
      if (checkpoint().recoverNext) box.failMessages.clear();
      if (!yielded) break;
    }
    expect(checkpoint()).toMatchObject({ phase: 'done', recoverNext: true, rewalkAllNext: true });
    await run();
    expect(live()).toEqual([]);
  });

  it('a failed addition never holds back its folder: a later deletion is still seen, and the addition is imported', async () => {
    for (let i = 1; i <= 100; i++) box.add('inbox', `m${i}`, NOW - i * 1000);
    box.add('inbox', 'bad', NOW - 500);
    box.failMessages.add('bad');
    await run();
    expect(live()).toHaveLength(100);
    box.destroy('m5');
    box.failMessages.delete('bad');
    await run();
    expect(live()).not.toContain('m5');
    expect(live()).toContain('bad');
    expect(live()).toHaveLength(100);
  });
  it('an addition that never reads keeps the folder moving: its link advances and it costs only its own reads', async () => {
    box.add('inbox', 'm-1', NOW - 1000);
    box.add('inbox', 'bad', NOW - 2000);
    box.failMessages.add('bad');
    await run();
    const link = (): string | null =>
      outlookFolders(db, account.id).find((f) => f.id === box.wellKnown.inbox)!.deltaLink;
    const first = link();
    expect(first).not.toBeNull();
    box.destroy('m-1');
    box.calls.length = 0;
    await run();
    expect(live()).toEqual([]);
    expect(link()).not.toBe(first);
    expect(box.calls.filter((c) => c.endsWith(' start'))).toEqual([]);
    expect(box.calls.filter((c) => c.endsWith(' bad'))).toEqual(['messageFolder bad']);
    box.calls.length = 0;
    await run();
    expect(box.calls.filter((c) => c.endsWith(' start'))).toEqual([]);
    expect(box.calls.filter((c) => c.endsWith(' bad'))).toEqual(['messageFolder bad']);
  });
  it('after an overflow the next check re-walks every folder from the start, then verifies, and clears both flags', async () => {
    for (const id of ['r-1', 'r-2', 'r-3']) box.add('inbox', id, NOW - 1000);
    await run({ maxVerifyIds: 2 });
    for (const id of ['a-1', 'a-2', 'a-3']) box.add('inbox', id, NOW - 1000);
    for (const id of ['r-1', 'r-2', 'r-3']) box.destroy(id);
    for (const id of ['a-1', 'a-2', 'a-3', 'r-1', 'r-2', 'r-3']) box.failMessages.add(id);
    await run({ maxVerifyIds: 2 });
    expect(live()).toEqual(['r-1', 'r-2', 'r-3']);
    expect(checkpoint()).toMatchObject({ phase: 'done', recoverNext: true, rewalkAllNext: true });
    box.failMessages.clear();
    box.calls.length = 0;
    await run({ maxVerifyIds: 2 });
    const held = [
      box.wellKnown.inbox!,
      box.wellKnown.sentitems!,
      box.wellKnown.drafts!,
      box.wellKnown.archive!,
      'clients',
    ];
    for (const f of held) expect(box.calls).toContain(`messageDelta ${f} start`);
    expect(box.calls.some((c) => c.startsWith('messageDelta') && c.includes('fake://'))).toBe(false);
    expect(live()).toEqual(['a-1', 'a-2', 'a-3']);
    expect(checkpoint()).toMatchObject({
      phase: 'done',
      recovering: false,
      recoverNext: false,
      rewalkAll: false,
      rewalkAllNext: false,
    });
    // The re-walk saved fresh links: the check after reads changes again.
    box.calls.length = 0;
    await run({ maxVerifyIds: 2 });
    expect(box.calls.filter((c) => c.endsWith(' start'))).toEqual([]);
  });
});
