/**
 * The iCloud Mail walk: the file size that it stores for an attachment part of the part list, and the retry of the due
 * set-aside items at the start of a run (make-source-imports-resilient 11.3, D6).
 */
import { describe, expect, it } from 'vitest';
import { IcloudUnavailableError } from '../../../shared/node/browser-session/icloud';
import type { SourceEnvelope } from '../../../source/contract';
import { SourceItemError, type SetAsideItem } from '../../../source/itemErrors';
import { fakeIcloudMail } from '../testing/fakeIcloudMail';
import type { IcloudMailReads } from '../source-client';
import { icloudPartFileSize, IcloudMailSourceConnector } from './connector';

describe('icloudPartFileSize', () => {
  it('gives the listed size of an identity encoding', () => {
    for (const encoding of [null, '7bit', '8bit', 'binary'])
      expect(icloudPartFileSize({ size: 300, encoding })).toBe(300);
  });

  it('gives an upper bound of the file size of a base64 part, so main can download it automatically', () => {
    for (const bytes of [0, 1, 2, 3, 17, 1000, 24_999_000]) {
      const listed = Math.ceil(bytes / 3) * 4;
      const size = icloudPartFileSize({ size: listed, encoding: 'BASE64' })!;
      expect(size).toBeGreaterThanOrEqual(bytes);
      expect(size - bytes).toBeLessThan(3);
    }
    // Line breaks in the listed size only make the file smaller than the bound.
    expect(icloudPartFileSize({ size: 78 * 10, encoding: 'base64' })).toBe(585);
  });

  it('gives the listed size of quoted-printable, which never decodes to more bytes', () => {
    expect(icloudPartFileSize({ size: 120, encoding: 'quoted-printable' })).toBe(120);
  });

  it('gives null for a listed size that is not a count', () => {
    expect(icloudPartFileSize({ size: -1, encoding: 'base64' })).toBeNull();
    expect(icloudPartFileSize({ size: 1.5, encoding: null })).toBeNull();
  });
});

describe('the retry of due set-aside items (make-source-imports-resilient 11.3)', () => {
  const NOW = Date.UTC(2026, 11, 6);
  /** The fake's 1 message: INBOX, UID validity 7, UID 3. */
  const KEY = 'INBOX:7:3';

  /** The envelope of the retry: the second envelope of a run, after the empty first one. */
  async function retryEnvelope(
    due: Array<Pick<SetAsideItem, 'kind' | 'key'>>,
    client: IcloudMailReads = fakeIcloudMail({ now: NOW }),
  ): Promise<SourceEnvelope & { type: 'batch' }> {
    const connector = new IcloudMailSourceConnector({
      client,
      accountId: 'account-1',
      accountKey: 'ada@icloud.example',
      generation: 1,
      operationId: 'operation-1',
      epoch: 'icloud:ada@icloud.example',
      days: 30,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      ports: {
        progress: () => ({ checkpoint: null, sequence: 0 }),
        heldFlags: () => new Map(),
        stored: () => undefined,
        dueSetAside: () => due.map((item) => ({ ...item, code: 'apple-mail-folder-refused', tries: 1 })),
      },
    });
    const envelopes: SourceEnvelope[] = [];
    for await (const envelope of connector.backfill()) {
      envelopes.push(envelope);
      if (envelopes.length === 2) break;
    }
    const envelope = envelopes[1]!;
    if (envelope.type !== 'batch') throw new Error('the retry gives a batch');
    return envelope;
  }
  const upserted = (e: SourceEnvelope & { type: 'batch' }) =>
    e.mutations.flatMap((m) => (m.type === 'upsert' ? [m.payload.nativeKey] : []));

  it('reads a due folder by its list, stores its messages and takes it off the list', async () => {
    const e = await retryEnvelope([{ kind: 'folder', key: 'INBOX' }]);
    expect(upserted(e)).toEqual([KEY]);
    expect(e.restored).toEqual([{ kind: 'folder', key: 'INBOX' }]);
    expect(e.setAside).toBeUndefined();
  });

  it('sets a due folder aside again when iCloud still refuses its list', async () => {
    const client: IcloudMailReads = {
      ...fakeIcloudMail({ now: NOW }),
      list: async () => {
        throw new SourceItemError('apple-mail-folder-refused', 'folder', 'INBOX');
      },
    };
    const e = await retryEnvelope([{ kind: 'folder', key: 'INBOX' }], client);
    expect(upserted(e)).toEqual([]);
    expect(e.restored).toBeUndefined();
    expect(e.setAside).toEqual([{ kind: 'folder', key: 'INBOX', code: 'apple-mail-folder-refused' }]);
  });

  it('takes a due folder that the account no longer has off the list, and reads nothing', async () => {
    const e = await retryEnvelope([{ kind: 'folder', key: 'Old Projects' }]);
    expect(upserted(e)).toEqual([]);
    expect(e.restored).toEqual([{ kind: 'folder', key: 'Old Projects' }]);
  });

  it('reads a due message by its UID, stores it and takes it off the list', async () => {
    const e = await retryEnvelope([{ kind: 'message', key: KEY }]);
    expect(upserted(e)).toEqual([KEY]);
    expect(e.restored).toEqual([{ kind: 'message', key: KEY }]);
  });

  it('reads a message once when both it and its folder are due', async () => {
    const e = await retryEnvelope([
      { kind: 'folder', key: 'INBOX' },
      { kind: 'message', key: KEY },
    ]);
    expect(upserted(e)).toEqual([KEY]);
    expect(e.restored).toEqual([
      { kind: 'folder', key: 'INBOX' },
      { kind: 'message', key: KEY },
    ]);
  });
});

describe('the walk of the folders (make-source-imports-resilient review M1, S2, S3, S8)', () => {
  const NOW = Date.UTC(2026, 11, 6);
  const ME = 'ada@icloud.example';

  /**
   * An iCloud Mail account with `count` messages in each of `folders`, UID 1 the newest. `threadOf` gives each UID its
   * thread (default: its own). `bad`: UIDs whose thread entry has another form. `deadThreads`: threads whose read
   * answers 500 for ever. `refused`: folders whose list iCloud refuses. `notInThread`: UIDs that their thread read
   * does not give (no entry, and no entry of another form), as iCloud does for 3 of 5 sampled messages (2026-12-09).
   * `gone`: UIDs that their thread read does not give and whose own read iCloud refuses, as the client reports a 404.
   */
  function account(o: {
    count: number;
    folders?: string[];
    threadOf?: (uid: number) => string;
    bad?: number[];
    deadThreads?: string[];
    refused?: string[];
    notInThread?: number[];
    gone?: number[];
  }): IcloudMailReads & { threadReads: string[]; contentReads: number[] } {
    const folders = o.folders ?? ['INBOX'];
    const threadOf = o.threadOf ?? ((uid: number) => `t${uid}`);
    const item = (uid: number) => ({
      identifier: `i${uid}`,
      uid,
      threadId: threadOf(uid),
      flags: 0,
      receivedAt: NOW - uid * 1000,
      size: 10,
      hasAttachment: false,
    });
    const uids = Array.from({ length: o.count }, (_, i) => i + 1);
    const reads = {
      threadReads: [] as string[],
      contentReads: [] as number[],
    };
    const meta = (uid: number) => ({
      uid,
      folder: 'INBOX',
      subject: `Note ${uid}`,
      from: ['Dee <dee@example.com>'],
      to: [ME],
      cc: [],
      bcc: [],
      sentAt: NOW - uid * 1000,
      receivedAt: NOW - uid * 1000,
      flags: [],
      messageId: `<m${uid}@example.com>`,
      parts: [
        {
          partId: '1',
          contentType: 'text/plain',
          params: 'charset=utf-8',
          encoding: '7bit',
          size: 6,
          isAttach: false,
          disposition: null,
          fileName: null,
          contentId: null,
        },
      ],
    });
    return Object.assign(reads, {
      account: async () => ME,
      mailboxes: async () =>
        folders.map((name, i) => ({ id: String(i + 1), name, uidValidity: 7, messageCount: o.count, unseenCount: 0 })),
      list: async (box: { name: string }, page: { before: number | null; limit: number }) => {
        if (o.refused?.includes(box.name)) throw new SourceItemError('apple-mail-folder-refused', 'folder', box.name);
        return uids
          .map(item)
          .filter((m) => page.before === null || m.receivedAt < page.before)
          .slice(0, page.limit);
      },
      listUids: async (_box: unknown, wanted: readonly number[]) => uids.filter((u) => wanted.includes(u)).map(item),
      thread: async (_folder: string, threadId: string) => {
        reads.threadReads.push(threadId);
        if (o.deadThreads?.includes(threadId)) throw new IcloudUnavailableError(500);
        const absent = [...(o.notInThread ?? []), ...(o.gone ?? [])];
        const members = uids.filter((u) => threadOf(u) === threadId && !absent.includes(u));
        return {
          messages: members.filter((u) => !o.bad?.includes(u)).map(meta),
          bad: members.filter((u) => o.bad?.includes(u)).map(String),
        };
      },
      content: async (_folder: string, uid: number) => {
        reads.contentReads.push(uid);
        // The client's answer to a refused message read (`message/get` 404).
        if (o.gone?.includes(uid)) throw new SourceItemError('apple-mail-message-unreadable', 'message', null);
        return { header: `Message-ID: <m${uid}@example.com>`, parts: { '1': 'Hi Ada' } };
      },
      partBytes: async () => Buffer.alloc(0),
      changePoint: async () => ({ modseq: 1, threadmodseq: 1 }),
      vanished: async () => ({ uids: [], modseq: 1, threadmodseq: 1 }),
    });
  }

  /** 1 run of the connector to its end, with every envelope. */
  async function walk(
    client: IcloudMailReads,
    o: {
      held?: number[];
      due?: SetAsideItem[];
      aside?: string[];
    } = {},
  ): Promise<{ upserted: string[]; setAside: SetAsideItem[]; restored: string[] }> {
    const connector = new IcloudMailSourceConnector({
      client,
      accountId: 'account-1',
      accountKey: ME,
      generation: 1,
      operationId: 'operation-1',
      epoch: `icloud:${ME}`,
      days: 30,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      ports: {
        progress: () => ({ checkpoint: null, sequence: 0 }),
        heldFlags: (keys) =>
          new Map(keys.filter((key) => o.held?.includes(Number(key.split(':')[2]))).map((key) => [key, 0])),
        stored: () => undefined,
        dueSetAside: () => (o.due ?? []).map((item) => ({ ...item, tries: 1 })),
        setAsideKeys: (kind) => new Set((o.aside ?? []).filter(() => kind === 'message')),
      },
    });
    const out = { upserted: [] as string[], setAside: [] as SetAsideItem[], restored: [] as string[] };
    for await (const e of connector.backfill()) {
      if (e.type !== 'batch') continue;
      for (const m of e.mutations) if (m.type === 'upsert') out.upserted.push(m.payload.nativeKey);
      out.setAside.push(...(e.setAside ?? []));
      out.restored.push(...(e.restored ?? []).map((item) => item.key));
    }
    return out;
  }

  // Value: protects=a few odd new messages in a page of held ones do not stop the Apple Account; fails_when=the tally
  // counts only the new messages of a page, so 4 odd new messages among 46 held ones read as a changed page;
  // why_new=review M1; seam=IcloudMailSourceConnector.backfill
  it('keeps the account going when 4 new messages of a page of 50 have another form and the others are held', async () => {
    const held = Array.from({ length: 46 }, (_, i) => i + 5);
    const out = await walk(account({ count: 50, bad: [1, 2, 3, 4] }), { held });
    expect(out.setAside.map((item) => item.key)).toEqual(['INBOX:7:1', 'INBOX:7:2', 'INBOX:7:3', 'INBOX:7:4']);
    // Most messages of a page of another form still stop the account.
    await expect(walk(account({ count: 6, bad: [1, 2, 3, 4] }))).rejects.toMatchObject({
      name: 'BrowserNeedsUpdateError',
    });
  });

  // Value: protects=1 thread that iCloud does not give does not end the run as an outage and does not hold the walk;
  // fails_when=each message of the thread reads the thread again and counts 1 transport failure, so a thread of 5
  // messages trips the 5-in-a-row rule at every run; why_new=review S3; seam=IcloudMailSourceConnector.backfill
  it('reads a thread that answers 500 once, sets all its messages aside, and counts 1 failure', async () => {
    const client = account({ count: 8, threadOf: (uid) => (uid <= 6 ? 'big' : `t${uid}`), deadThreads: ['big'] });
    const out = await walk(client);
    expect(out.upserted).toEqual(['INBOX:7:7', 'INBOX:7:8']);
    expect(out.setAside).toHaveLength(6);
    expect(new Set(out.setAside.map((item) => item.code))).toEqual(new Set(['apple-mail-message-unavailable']));
    // The thread is read twice (the guard's retry), not once for each message.
    expect(client.threadReads.filter((id) => id === 'big')).toHaveLength(2);
  });

  // Value: protects=a changed folder list stops the account; fails_when=a refused folder counts for no rule, so a
  // walk in which every folder is refused completes with 0 messages and reads as connected for ever; why_new=review
  // S2; seam=IcloudMailSourceConnector.backfill
  it('sets aside 1 refused folder of 5, and stops the account when every folder is refused', async () => {
    const folders = ['INBOX', 'Archive', 'Sent Messages', 'Drafts', 'Work'];
    const one = await walk(account({ count: 1, folders, refused: ['Work'] }));
    expect(one.setAside).toEqual([{ kind: 'folder', key: 'Work', code: 'apple-mail-folder-refused' }]);
    expect(one.upserted).toHaveLength(4);
    await expect(walk(account({ count: 1, folders: folders.slice(0, 4), refused: folders }))).rejects.toMatchObject({
      name: 'BrowserNeedsUpdateError',
    });
  });

  // Value: protects=a set-aside message costs 1 read a day, and its tries count once a run; fails_when=the walk reads
  // a set-aside message again at each run and records it again, and a due one is read by the retry and by the walk;
  // why_new=review S8; seam=IcloudMailSourceConnector.backfill
  it('does not read a set-aside message in the walk, and reads a due one once', async () => {
    const client = account({ count: 3, bad: [2] });
    const waiting = await walk(client, { aside: ['INBOX:7:2'] });
    expect(waiting.upserted).toEqual(['INBOX:7:1', 'INBOX:7:3']);
    expect(waiting.setAside).toEqual([]);
    const due = account({ count: 3, bad: [2] });
    const retried = await walk(due, {
      aside: ['INBOX:7:2'],
      due: [{ kind: 'message', key: 'INBOX:7:2', containerKey: 'INBOX', code: 'apple-mail-message-unreadable' }],
    });
    expect(retried.setAside.map((item) => item.key)).toEqual(['INBOX:7:2']);
    // The retry reads its thread once, and the walk does not read it again.
    expect(due.threadReads.filter((id) => id === 't2')).toHaveLength(1);
  });

  // Value: protects=a listed message that its thread read does not give is stored from its own read; fails_when=the
  // walk keeps only the messages of the thread answer, so the 3 of 5 real messages without a thread entry are lost;
  // why_new=real-account check 2026-12-09 (`thread_without_meta: 3`); seam=IcloudMailSourceConnector.backfill
  it('stores a listed message from its own header block when its thread read does not give it', async () => {
    const client = account({ count: 3, notInThread: [2] });
    const out = await walk(client);
    expect(out.upserted).toEqual(['INBOX:7:1', 'INBOX:7:2', 'INBOX:7:3']);
    expect(out.setAside).toEqual([]);
    // The header block first, then the text part.
    expect(client.contentReads.filter((uid) => uid === 2)).toHaveLength(2);
  });

  // Value: protects=a listed message that neither its thread nor its own read gives is never lost in silence;
  // fails_when=the walk drops it with no set-aside entry and moves its cursor past it, so the row reads complete and
  // a mailbox-wide change counts for no rule; why_new=real-account check 2026-12-09; seam=IcloudMailSourceConnector
  it('sets aside a listed message that neither its thread read nor its own read gives, and reads it again when due', async () => {
    const entry: SetAsideItem = {
      kind: 'message',
      key: 'INBOX:7:2',
      containerKey: 'INBOX',
      code: 'apple-mail-message-missing',
    };
    const first = await walk(account({ count: 3, gone: [2] }));
    expect(first.upserted).toEqual(['INBOX:7:1', 'INBOX:7:3']);
    expect(first.setAside).toEqual([entry]);
    // The retry reads it by its UID: still missing, it is set aside again.
    const still = await walk(account({ count: 3, gone: [2] }), { held: [1, 3], aside: [entry.key], due: [entry] });
    expect(still.upserted).toEqual([]);
    expect(still.setAside).toEqual([entry]);
    expect(still.restored).toEqual([]);
    // Once iCloud gives it, the retry stores it and takes it off the list.
    const back = await walk(account({ count: 3 }), { held: [1, 3], aside: [entry.key], due: [entry] });
    expect(back.upserted).toEqual([entry.key]);
    expect(back.restored).toEqual([entry.key]);
  });

  // Value: protects=a changed message read stops the account by the tally; fails_when=messages that no read gives count
  // for no rule, so a mailbox-wide change imports nothing and reads as connected; seam=IcloudMailSourceConnector
  it('stops the account when most new messages are given by neither their thread read nor their own read', async () => {
    await expect(walk(account({ count: 6, gone: [1, 2, 3, 4] }))).rejects.toMatchObject({
      name: 'BrowserNeedsUpdateError',
    });
  });
});
