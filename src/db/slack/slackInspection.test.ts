import { describe, expect, it } from 'vitest';
import { listInspectedContent, listInboxSource, inspectContent } from '../source/sourceInspection';
import { listInboxFeed } from '../inbox/inboxFeed';
import { inboxAccountCounts, isInboxRecord } from '../inbox/inboxMembership';
import { setRecordRead } from '../inbox/recordReadState';
import {
  markSlackConversationRefused,
  setSlackSelection,
  setSlackThreadState,
  setSlackVips,
  upsertSlackCatalog,
} from './slackConversations';
import {
  deferOlderSlackFiles,
  freeSlackFiles,
  pendingSlackFile,
  requestSlackFile,
  settleFreedSlackFiles,
  slackReclaimable,
  SLACK_FREE_SUGGEST_BYTES,
} from './slackFiles';
import {
  applySlackCounts,
  catalogEntry,
  ME,
  party,
  slackHarness,
  slackMessage,
  slackTs,
  type SlackHarness,
} from '../testing/slack';
import { readAttachmentFacts } from '../source/sourceAttachments';
import { setSourceEnabled } from '../source/sourceAccounts';
import { pauseSlack } from './slackAccounts';
import { slackSummaries } from './slackInspection';

const ANA = party('U1ANA', 'Anna'),
  DEV = party('U2DEV', 'Dev'),
  PRI = party('U3PRI', 'Priya');
const NOW = Date.UTC(2026, 9, 1);
const S = Math.floor(NOW / 1000);
const ids = (t: SlackHarness, keys: string[]): string[] => keys.map((k) => t.record(k).id);

function busy(): { t: SlackHarness; keys: Record<string, string> } {
  const t = slackHarness([
    catalogEntry('D1', 'im'),
    catalogEntry('C1', 'channel', { name: 'design', starred: true }),
    catalogEntry('C2', 'channel', { name: 'random', muted: true }),
    catalogEntry('C3', 'channel', { name: 'eng' }),
  ]);
  setSlackVips(t.db, t.account, ['U3PRI']);
  const m = {
    dm: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 600), from: ANA, to: [ANA] }),
    dmOut: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 500), from: ME, to: [ANA] }),
    starred: slackMessage({ conversation: 'C1', ts: slackTs(S - 400), from: DEV }),
    mutedMention: slackMessage({ conversation: 'C2', ts: slackTs(S - 390), from: DEV, mentionsSelf: true }),
    mutedChannel: slackMessage({ conversation: 'C2', ts: slackTs(S - 380), from: DEV, body: '@channel office closed' }),
    mutedVip: slackMessage({ conversation: 'C2', ts: slackTs(S - 370), from: PRI }),
    plain: slackMessage({ conversation: 'C3', ts: slackTs(S - 300), from: DEV }),
    mention: slackMessage({ conversation: 'C3', ts: slackTs(S - 290), from: DEV, mentionsSelf: true }),
    vip: slackMessage({ conversation: 'C3', ts: slackTs(S - 280), from: PRI }),
    parent: slackMessage({
      conversation: 'C3',
      ts: slackTs(S - 270),
      from: DEV,
      threadTs: slackTs(S - 270),
      replyCount: 3,
    }),
    reply: slackMessage({
      conversation: 'C3',
      name: '#eng',
      ts: slackTs(S - 260),
      from: ANA,
      threadTs: slackTs(S - 270),
    }),
    join: slackMessage({ conversation: 'C3', ts: slackTs(S - 250), from: ANA, system: true }),
  };
  t.send(Object.values(m));
  setSlackThreadState(t.db, t.account, 'C3', slackTs(S - 270), true, slackTs(S - 270));
  return { t, keys: Object.fromEntries(Object.entries(m).map(([k, p]) => [k, p.nativeKey])) };
}

describe('Slack Inbox (D118)', () => {
  it('takes DMs, starred conversations, direct mentions, VIPs and followed threads, and a muted channel only for mentions', () => {
    const { t, keys } = busy();
    const inbox = listInboxSource(t.db, { source: 'slack', accountId: t.account, limit: 50 })
      .rows.map((r) => r.id)
      .sort();
    expect(inbox).toEqual(
      ids(t, [keys.dm!, keys.starred!, keys.mutedMention!, keys.mention!, keys.vip!, keys.reply!]).sort(),
    );
    expect(listInspectedContent(t.db, { source: 'slack', accountId: t.account, limit: 50 }).rows).toHaveLength(12);
    expect(inboxAccountCounts(t.db).find((c) => c.source === 'slack')).toMatchObject({ count: 6 });
    expect(isInboxRecord(t.db, t.record(keys.plain!).id)).toBe(false);
  });

  it('moves messages in and out when Slack changes a star', () => {
    const { t, keys } = busy();
    upsertSlackCatalog(t.db, t.account, [catalogEntry('C3', 'channel', { name: 'eng', starred: true })], NOW);
    expect(isInboxRecord(t.db, t.record(keys.plain!).id)).toBe(true);
    upsertSlackCatalog(t.db, t.account, [catalogEntry('C1', 'channel', { name: 'design' })], NOW);
    expect(isInboxRecord(t.db, t.record(keys.starred!).id)).toBe(false);
  });

  it("reads unread from Slack's read points, never the 7-day window, and the user's choice wins", () => {
    const { t, keys } = busy();
    const unread = (key: string): boolean | undefined =>
      listInboxSource(t.db, { source: 'slack', accountId: t.account, limit: 50 }).rows.find(
        (r) => r.id === t.record(key).id,
      )?.unread;
    // No read point recorded yet: read.
    expect(unread(keys.dm!)).toBe(false);
    applySlackCounts(
      t.db,
      t.account,
      [{ conversationId: 'D1', lastRead: slackTs(S - 700), latest: slackTs(S - 500), mentionCount: 0 }],
      NOW,
    );
    expect(unread(keys.dm!)).toBe(true);
    applySlackCounts(
      t.db,
      t.account,
      [{ conversationId: 'D1', lastRead: slackTs(S - 500), latest: slackTs(S - 500), mentionCount: 0 }],
      NOW,
    );
    expect(unread(keys.dm!)).toBe(false);
    setRecordRead(t.db, t.record(keys.dm!).id, false, NOW);
    expect(unread(keys.dm!)).toBe(true);
    // A thread reply reads against its thread's read point.
    applySlackCounts(
      t.db,
      t.account,
      [{ conversationId: 'C3', lastRead: slackTs(S), latest: slackTs(S), mentionCount: 0 }],
      NOW,
    );
    expect(unread(keys.reply!)).toBe(true);
  });
});

describe('Slack in the All sources feed', () => {
  it('pages sparse eligible Slack rows exactly once, newest first', () => {
    const t = slackHarness([catalogEntry('C9', 'channel', { name: 'noise' }), catalogEntry('D1', 'im')]);
    const payloads = [];
    for (let i = 0; i < 120; i++)
      payloads.push(slackMessage({ conversation: 'C9', ts: slackTs(S - 10_000 + i * 10), from: DEV }));
    for (let i = 0; i < 7; i++)
      payloads.push(
        slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 9_995 + i * 170), from: ANA, to: [ANA] }),
      );
    t.send(payloads);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listInboxFeed(t.db, { limit: 3, ...(cursor ? { cursor } : {}) });
      seen.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });
});

describe('Slack Content', () => {
  it('lists messages only, and opens a reply with its thread and the parent noted', () => {
    const { t, keys } = busy();
    const detail = inspectContent(t.db, t.record(keys.reply!).id);
    if (detail?.source !== 'slack') throw new Error('not a Slack detail');
    expect(detail.bodyFormat).toBe('text');
    expect(detail.conversation).toMatchObject({ name: '#eng', kind: 'channel' });
    expect(detail.thread).toMatchObject({ parentImported: true, missingReplies: 2 });
    expect(detail.thread?.items.map((i) => [i.parent, i.current])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(detail.thread).toMatchObject({ earlier: 0, later: 0 });
  });

  // Value: protects=a later reply of a long thread is shown, highlighted, and nothing imported is counted as missing (content-inspection thread context); fails_when=the window is the thread's first 200 messages; why_new=review finding on add-slack-source; seam=inspectSlack
  it('opens a late reply of a 300-reply thread inside its window, with honest counts around it', () => {
    const t = slackHarness([catalogEntry('C5', 'channel', { name: 'launch' })]);
    const parentTs = slackTs(S - 100_000);
    const replyTs = (i: number) => slackTs(S - 99_000 + i * 10);
    t.send([
      slackMessage({ conversation: 'C5', ts: parentTs, from: DEV, threadTs: parentTs, replyCount: 300 }),
      ...Array.from({ length: 300 }, (_, i) =>
        slackMessage({ conversation: 'C5', ts: replyTs(i), from: i % 2 ? ANA : DEV, threadTs: parentTs }),
      ),
    ]);
    const open = (key: string) => {
      const d = inspectContent(t.db, t.record(key).id);
      if (d?.source !== 'slack' || !d.thread) throw new Error('no thread');
      return d.thread;
    };
    const late = open(`message:C5:${replyTs(280)}`);
    expect(late.items[0]).toMatchObject({ parent: true });
    expect(late.items.filter((i) => i.current)).toEqual([
      expect.objectContaining({ id: t.record(`message:C5:${replyTs(280)}`).id }),
    ]);
    // The parent, 100 replies before (180–279), the opened one and the 19 after it.
    expect(late.items).toHaveLength(1 + 100 + 1 + 19);
    expect(late).toMatchObject({ parentImported: true, missingReplies: 0, earlier: 180, later: 0 });
    const first = open(`message:C5:${parentTs}`);
    expect(first).toMatchObject({ missingReplies: 0, earlier: 0, later: 200 });
    expect(first.items).toHaveLength(1 + 100);
    expect(first.items[0]).toMatchObject({ parent: true, current: true });
  });

  // Value: protects=opening a long thread on main reads its messages' parties once, not once per shown row (up to 202); fails_when=the thread rows go back to contactsOfRecord per row; why_new=review finding on add-slack-source; seam=db.prepare spy on the participant read
  it("reads every shown thread message's parties in one read", () => {
    const t = slackHarness([catalogEntry('C5', 'channel', { name: 'launch' })]);
    const parentTs = slackTs(S - 100_000);
    t.send([
      slackMessage({ conversation: 'C5', ts: parentTs, from: DEV, threadTs: parentTs, replyCount: 50 }),
      ...Array.from({ length: 50 }, (_, i) =>
        slackMessage({
          conversation: 'C5',
          ts: slackTs(S - 99_000 + i * 10),
          from: i % 2 ? ANA : DEV,
          threadTs: parentTs,
        }),
      ),
    ]);
    const reads: string[] = [];
    const prepare = t.db.prepare.bind(t.db);
    (t.db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (sql.includes('FROM source_participant_identifiers p')) reads.push(sql);
      return prepare(sql);
    };
    let items: number;
    try {
      const d = inspectContent(t.db, t.record(`message:C5:${slackTs(S - 99_000 + 250)}`).id);
      if (d?.source !== 'slack' || !d.thread) throw new Error('no thread');
      items = d.thread.items.length;
    } finally {
      delete (t.db as unknown as { prepare?: unknown }).prepare;
    }
    expect(items).toBe(51);
    // The opened message's own parties, then the thread's.
    expect(reads).toHaveLength(2);
  });

  // Value: protects=source-storage fidelity: reactions keep who reacted, and a linked document shows its link with nothing queued; fails_when=reactors are dropped or a link is lost or a download is queued for it; why_new=review finding on add-slack-source; seam=repository -> inspectSlack
  it("shows who reacted by profile name and a linked document's own link", () => {
    const t = slackHarness([catalogEntry('C6', 'channel', { name: 'docs' })]);
    const profile = (userId: string, displayName: string) => ({
      source: 'slack' as const,
      type: 'profile' as const,
      nativeKey: `profile:${userId}`,
      teamId: 'T0FIXTURE',
      userId,
      handle: `slack:T0FIXTURE:${userId}`,
      realName: null,
      displayName,
      jobTitle: null,
      email: null,
      phone: null,
      bot: false,
      deactivated: false,
      external: false,
      self: false,
      context: 'work' as const,
      title: displayName,
      timestamp: null,
      body: '',
      bodyFormat: 'text' as const,
      bodyStatus: 'source-empty' as const,
    });
    const msg = {
      ...slackMessage({
        conversation: 'C6',
        ts: slackTs(S - 50),
        from: ANA,
        attachments: [
          {
            key: 'F9LINK',
            name: null,
            title: 'Roadmap',
            mimeType: 'application/vnd.google-apps.document',
            size: null,
            mode: 'external',
            downloadable: false,
            externalUrl: 'https://docs.google.com/document/d/abc/edit',
          },
        ],
      }),
      reactions: [{ emoji: 'eyes', count: 3, self: true, users: ['slack:T0FIXTURE:U2DEV', 'slack:T0FIXTURE:U0ME'] }],
    };
    t.send([profile('U2DEV', 'dev'), msg]);
    const detail = inspectContent(t.db, t.record(msg.nativeKey).id);
    if (detail?.source !== 'slack') throw new Error('not a Slack detail');
    expect(detail.reactions).toEqual([{ emoji: 'eyes', count: 3, self: true, by: ['dev', 'You'] }]);
    expect(detail.attachments).toEqual([
      expect.objectContaining({
        name: 'Roadmap',
        state: 'unavailable',
        link: 'https://docs.google.com/document/d/abc/edit',
      }),
    ]);
    expect(pendingSlackFile(t.db, t.account, NOW)).toBeUndefined();
    // Ask's attachment facts carry no address.
    expect(JSON.stringify(readAttachmentFacts(t.db, 'slack', detail.id))).not.toContain('https:');
  });
});

describe('Slack files (D120)', () => {
  const file = (key: string, size = 60 * 1024 * 1024) => ({
    key,
    name: `${key}.png`,
    title: null,
    mimeType: 'image/png',
    size,
    mode: 'hosted',
    downloadable: true,
    externalUrl: null,
  });
  it('reconciles old states and keeps freed small copies on demand', () => {
    const t = slackHarness([catalogEntry('C1', 'channel')]);
    t.send([
      slackMessage({
        conversation: 'C1',
        ts: slackTs(S - 200 * 86_400),
        from: DEV,
        attachments: [file('F1SMALL', 100), file('F2LARGE', 25_000_000), file('F3FREED', 100)],
      }),
    ]);
    const ids = t.db
      .prepare(
        "SELECT attachment_key key,id FROM slack_attachments WHERE attachment_key IN ('F1SMALL','F2LARGE','F3FREED')",
      )
      .all() as Array<{ key: string; id: string }>;
    const id = (key: string): string => ids.find((row) => row.key === key)!.id;
    t.db.prepare("UPDATE slack_attachment_downloads SET state='on-demand' WHERE attachment_id=?").run(id('F1SMALL'));
    t.db.prepare("UPDATE slack_attachment_downloads SET state='pending' WHERE attachment_id=?").run(id('F2LARGE'));
    t.db
      .prepare(
        "UPDATE slack_attachment_downloads SET state='on-demand',error_code='slack-space-freed' WHERE attachment_id=?",
      )
      .run(id('F3FREED'));
    expect(deferOlderSlackFiles(t.db, t.account, NOW)).toBe(2);
    const states = t.db.prepare('SELECT state FROM slack_attachment_downloads WHERE attachment_id=?');
    expect(
      [id('F1SMALL'), id('F2LARGE'), id('F3FREED')].map((value) => (states.get(value) as { state: string }).state),
    ).toEqual(['pending', 'on-demand', 'on-demand']);
    expect(pendingSlackFile(t.db, t.account, NOW)?.id).toBe(id('F1SMALL'));
    t.send([
      slackMessage({
        conversation: 'C1',
        ts: slackTs(S - 200 * 86_400),
        from: DEV,
        attachments: [file('F1SMALL', 101), file('F2LARGE', 25_000_000), file('F3FREED', 101)],
      }),
    ]);
    expect(states.get(id('F3FREED'))).toEqual({ state: 'on-demand' });
    expect(requestSlackFile(t.db, id('F3FREED'), NOW + 1)).toBe(true);
    expect(pendingSlackFile(t.db, t.account, NOW)?.id).toBe(id('F3FREED'));
    t.db.close();
  });
  it('downloads small files, keeps large ones on demand, and frees old unopened copies', () => {
    const t = slackHarness([catalogEntry('C1', 'channel')]);
    const old = slackMessage({
      conversation: 'C1',
      ts: slackTs(S - 200 * 86_400),
      from: DEV,
      attachments: [file('F1OLD'), file('F2OLD')],
    });
    const recent = slackMessage({
      conversation: 'C1',
      ts: slackTs(S - 86_400),
      from: DEV,
      attachments: [file('F3NEW', 1_000_000)],
    });
    t.send([old, recent]);
    expect(deferOlderSlackFiles(t.db, t.account, NOW)).toBe(0);
    expect(pendingSlackFile(t.db, t.account, NOW)?.attachment_key).toBe('F3NEW');
    const oldIds = (
      t.db
        .prepare("SELECT id FROM slack_attachments WHERE attachment_key IN ('F1OLD','F2OLD') ORDER BY attachment_key")
        .all() as Array<{ id: string }>
    ).map((r) => r.id);
    expect(requestSlackFile(t.db, oldIds[0]!, NOW)).toBe(true);
    expect(pendingSlackFile(t.db, t.account, NOW)?.attachment_key).toBe('F1OLD');
    // Pretend both old copies were downloaded; F1 was opened just now, F2 long ago.
    t.db
      .prepare(
        "UPDATE slack_attachment_downloads SET state='downloaded',relative_path='x/'||attachment_id,byte_count=60*1024*1024 WHERE attachment_id IN (?,?)",
      )
      .run(oldIds[0], oldIds[1]);
    t.db
      .prepare('UPDATE slack_attachment_downloads SET last_viewed_at=?,requested_at=? WHERE attachment_id=?')
      .run(NOW - 40 * 86_400_000, NOW - 40 * 86_400_000, oldIds[1]);
    expect(slackReclaimable(t.db, t.account, NOW)).toEqual({
      files: 1,
      bytes: 60 * 1024 * 1024,
      suggest: 60 * 1024 * 1024 >= SLACK_FREE_SUGGEST_BYTES,
    });
    const cleanups = (): number => (t.db.prepare('SELECT count(*) n FROM slack_file_cleanup').get() as { n: number }).n;
    const state = () =>
      t.db.prepare('SELECT state, relative_path FROM slack_attachment_downloads WHERE attachment_id=?').get(oldIds[1]);
    // Journaled and on demand; a copy the cleanup did not delete goes back to downloaded and is not reported.
    let freeing = freeSlackFiles(t.db, t.account, NOW);
    expect(freeing.map((f) => [f.id, f.bytes])).toEqual([[oldIds[1], 60 * 1024 * 1024]]);
    expect(state()).toEqual({ state: 'on-demand', relative_path: null });
    expect(cleanups()).toBe(1);
    expect(settleFreedSlackFiles(t.db, t.account, freeing, NOW)).toEqual({ files: 0, bytes: 0 });
    expect(state()).toEqual({ state: 'downloaded', relative_path: `x/${oldIds[1]}` });
    expect(cleanups()).toBe(0);
    expect(slackReclaimable(t.db, t.account, NOW).files).toBe(1);
    // Opened and then cancelled before settlement: the row moved on, so the cleanup entry stays to drain the copy later.
    freeing = freeSlackFiles(t.db, t.account, NOW);
    t.db.prepare("UPDATE slack_attachment_downloads SET state='cancelled' WHERE attachment_id=?").run(oldIds[1]);
    expect(settleFreedSlackFiles(t.db, t.account, freeing, NOW)).toEqual({ files: 0, bytes: 0 });
    expect(state()).toEqual({ state: 'cancelled', relative_path: null });
    expect(t.db.prepare('SELECT relative_path FROM slack_file_cleanup').pluck().all()).toEqual([`x/${oldIds[1]}`]);
    t.db.prepare('DELETE FROM slack_file_cleanup').run();
    t.db
      .prepare(
        "UPDATE slack_attachment_downloads SET state='downloaded',relative_path='x/'||attachment_id WHERE attachment_id=?",
      )
      .run(oldIds[1]);
    // Drained by the cleanup: reported, and on demand.
    freeing = freeSlackFiles(t.db, t.account, NOW);
    t.db.prepare('DELETE FROM slack_file_cleanup').run();
    expect(settleFreedSlackFiles(t.db, t.account, freeing, NOW)).toEqual({ files: 1, bytes: 60 * 1024 * 1024 });
    expect(state()).toEqual({ state: 'on-demand', relative_path: null });
    expect((t.db.prepare('SELECT count(*) n FROM slack_messages').get() as { n: number }).n).toBe(2);
  });

  // Value: protects=opening a message of a disconnected workspace neither stamps nor queues its file; fails_when=the stamp is written before the refusal and survives it (or the refusal moves after the queueing); why_new=review finding on add-slack-source; seam=none
  it('refuses a file of a disconnected workspace before writing anything', () => {
    const t = slackHarness([catalogEntry('C1', 'channel')]);
    t.send([
      slackMessage({ conversation: 'C1', ts: slackTs(S - 200 * 86_400), from: DEV, attachments: [file('F1OLD')] }),
    ]);
    deferOlderSlackFiles(t.db, t.account, NOW);
    const id = t.db.prepare("SELECT id FROM slack_attachments WHERE attachment_key='F1OLD'").pluck().get() as string;
    setSourceEnabled(t.db, t.account, false);
    expect(() => requestSlackFile(t.db, id, NOW)).toThrow(expect.objectContaining({ code: 'reconnect-required' }));
    expect(
      t.db
        .prepare('SELECT state, last_viewed_at, requested_at FROM slack_attachment_downloads WHERE attachment_id=?')
        .get(id),
    ).toEqual({ state: 'on-demand', last_viewed_at: null, requested_at: null });
  });

  it('suggests Free up space only from 100 MB', () => {
    const t = slackHarness([catalogEntry('C1', 'channel')]);
    t.send([
      slackMessage({
        conversation: 'C1',
        ts: slackTs(S - 200 * 86_400),
        from: DEV,
        attachments: [file('F1', 40 * 1024 * 1024)],
      }),
    ]);
    t.db
      .prepare("UPDATE slack_attachment_downloads SET state='downloaded',relative_path='x',byte_count=40*1024*1024")
      .run();
    expect(slackReclaimable(t.db, t.account, NOW).suggest).toBe(false);
  });
});

describe('Slack summaries', () => {
  // Value: protects=Content's Slack summary says paused exactly while the pause runs, on the caller's clock; fails_when=the summary reads the wall clock (Date.now) instead of the injected one; why_new=review finding on add-slack-source; seam=none
  it('reads the pause on the clock it is given', () => {
    const t = slackHarness([catalogEntry('C1', 'channel')]);
    pauseSlack(t.db, t.account, NOW + 15 * 60_000 + 30_000);
    const at = (now: number) => slackSummaries(t.db, now).find((x) => x.accountId === t.account)!;
    expect(at(NOW + 15 * 60_000)).toMatchObject({
      phase: 'paused',
      slack: expect.objectContaining({ pausedUntil: NOW + 15 * 60_000 + 30_000 }),
    });
    expect(at(NOW + 16 * 60_000)).toMatchObject({ slack: expect.objectContaining({ pausedUntil: null }) });
    expect(at(NOW + 16 * 60_000).phase).not.toBe('paused');
  });

  // Value: protects=Content names the selected conversations Slack refuses with Slack's code (a few, the rest counted, never message text), and one set aside after SLACK_REFUSED_SET_ASIDE refusals no longer reads as still importing; fails_when=the summary omits refusals, names an unselected one, or still counts a set-aside conversation as importing; why_new=P1 TODO "one refused conversation blocks every later check"; seam=none
  it('names the conversations Slack refuses, and one set aside is not importing', () => {
    const t = slackHarness([
      catalogEntry('C1', 'channel', { name: 'design' }),
      catalogEntry('C2', 'channel', { name: 'random' }),
      catalogEntry('C3', 'channel', { name: 'eng' }),
      catalogEntry('C4', 'channel', { name: 'ops' }),
      catalogEntry('C5', 'channel', { name: 'unchosen' }),
      catalogEntry('D1', 'im', { name: 'Anna' }),
    ]);
    setSlackSelection(
      t.db,
      t.account,
      ['C1', 'C2', 'C3', 'C4'].map((id) => ({ conversationId: id, selected: true })),
      NOW,
    );
    const at = () => slackSummaries(t.db, NOW).find((x) => x.accountId === t.account)!.slack!;
    expect(at().refused).toEqual({ count: 0, examples: [] });
    const importing = at().importing;
    for (let n = 0; n < 3; n++) markSlackConversationRefused(t.db, t.account, 'C1', 'restricted_action', NOW + 1);
    markSlackConversationRefused(t.db, t.account, 'D1', 'ekm_access_denied', NOW + 2);
    markSlackConversationRefused(t.db, t.account, 'C2', 'team_access_not_granted', NOW + 3);
    markSlackConversationRefused(t.db, t.account, 'C3', 'restricted_action', NOW + 4);
    markSlackConversationRefused(t.db, t.account, 'C5', 'restricted_action', NOW + 5);
    expect(at().refused).toEqual({
      count: 4,
      examples: [
        { label: '#eng', code: 'restricted_action' },
        { label: '#random', code: 'team_access_not_granted' },
        { label: 'Anna', code: 'ekm_access_denied' },
      ],
    });
    // #design was refused three times in a row: set aside, no longer importing; the others still are.
    expect(at().importing).toBe(importing - 1);
  });
});
