import { it, expect } from 'vitest';
import { open } from '../index';
import { activateGmail, removeGmailSourceData } from '../gmail/gmailAccounts';
import { ensureSourceAccount, setSourceEnabled } from './sourceAccounts';
import {
  inspectionSummaries,
  listInspectedContent,
  inspectContent,
  gmailBodyCounts,
  readAccountContent,
} from './sourceInspection';
import { seedRecord } from '../rag/testing';
import type { InspectionPage } from '../../shared/web/sourceInspection';
import { setAccountMode, setAccountKind } from '../accountMode';
import { knowledgeAttachmentSourceSql } from './sourceAttachments';

it.each([
  ['gmail', 'google'],
  ['apple-mail', 'apple'],
  ['outlook-mail', 'microsoft'],
  ['imessage', 'apple'],
  ['whatsapp', 'whatsapp'],
  ['slack', 'slack'],
  ['google-calendar', 'google'],
  ['apple-calendar', 'apple'],
  ['apple-notes', 'apple'],
  ['obsidian', 'obsidian'],
  ['google-drive', 'google'],
] as const)('prepares the readonly issue query for %s', (source, brand) => {
  const db = open(':memory:');
  try {
    ensureSourceAccount(db, source, `issue-${source}`);
    expect(readAccountContent(db, { brand, key: `key:issue-${source}`, limit: 25 }).issues).toEqual({
      rows: [],
      total: 0,
      nextCursor: null,
    });
  } finally {
    db.close();
  }
});

it.each([
  ['gmail', 'gmail_attachments', 'gmail_attachment_downloads'],
  ['apple-mail', 'apple_mail_attachments', 'apple_mail_attachment_downloads'],
  ['outlook-mail', 'outlook_mail_attachments', 'outlook_mail_attachment_downloads'],
  ['imessage', 'imessage_attachments', 'imessage_attachment_copies'],
] as const)('%s shows withheld attachments as on-demand until Download is requested', (source, table, jobs) => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, source, `size-${source}`, {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = [
            {
              partKey: 'a',
              attachmentId: 'a',
              filename: 'a.pdf',
              mimeType: 'application/pdf',
              disposition: 'attachment',
              contentId: null,
              size: 25_000_000,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
        if (p.source === 'apple-mail')
          p.attachments = [
            {
              partKey: 'a',
              filename: 'a.pdf',
              mimeType: 'application/pdf',
              disposition: 'attachment',
              contentId: null,
              size: 25_000_000,
              bodyFormat: null,
              charset: null,
              locator: null,
            },
          ];
        if (p.source === 'outlook-mail')
          p.attachments = [
            {
              attachmentId: 'a',
              kind: 'file',
              filename: 'a.pdf',
              mimeType: 'application/pdf',
              size: 25_000_000,
              isInline: false,
              contentId: null,
              link: null,
            },
          ];
        if (p.source === 'imessage')
          p.attachments = [
            {
              key: 'a',
              filename: 'a.pdf',
              transferName: 'a.pdf',
              uti: 'com.adobe.pdf',
              mimeType: 'application/pdf',
              size: 25_000_000,
              sticker: false,
              originalPath: '/A/a.pdf',
              missing: false,
            },
          ];
      },
    });
    setSourceEnabled(db, record.account_id, true);
    const id = db.prepare(`SELECT id FROM ${table} WHERE record_id=?`).pluck().get(record.id) as string;
    const state = () => {
      const detail = inspectContent(db, record.id);
      return detail?.source === 'gmail' ||
        detail?.source === 'apple-mail' ||
        detail?.source === 'outlook-mail' ||
        detail?.source === 'imessage'
        ? detail.attachments[0]?.state
        : undefined;
    };
    const activation = () =>
      (db.prepare(knowledgeAttachmentSourceSql(source)).get() as { activation: string | null }).activation;
    expect(state()).toBe('on-demand');
    expect(activation()).toBe('fetch');
    db.prepare(`UPDATE ${table} SET declared_size=NULL WHERE id=?`).run(id);
    expect(state()).toBe('on-demand');
    db.prepare(`UPDATE ${table} SET declared_size=24999999 WHERE id=?`).run(id);
    expect(state()).toBe('pending');
    db.prepare(`UPDATE ${table} SET declared_size=25000000 WHERE id=?`).run(id);
    db.prepare(`UPDATE ${jobs} SET requested_at=1 WHERE attachment_id=?`).run(id);
    expect(state()).toBe('pending');
    expect(activation()).toBeNull();
    db.prepare(
      `UPDATE ${jobs} SET state='failed',error_code='attachment-auto-size-limit',requested_at=NULL WHERE attachment_id=?`,
    ).run(id);
    expect(state()).toBe('on-demand');
    expect(activation()).toBe('fetch');
    expect((db.prepare(knowledgeAttachmentSourceSql(source)).get() as { availability: string }).availability).toBe(
      'online',
    );
    const accountKey = db
      .prepare('SELECT account_key FROM source_accounts WHERE id=?')
      .pluck()
      .get(record.account_id) as string;
    const issueRequest = {
      brand:
        source === 'gmail'
          ? ('google' as const)
          : source === 'outlook-mail'
            ? ('microsoft' as const)
            : ('apple' as const),
      key: `key:${accountKey}`,
      limit: 25,
    };
    expect(readAccountContent(db, issueRequest).issues.rows.some((row) => row.recordId === record.id)).toBe(false);
    db.prepare(`UPDATE ${jobs} SET state='failed',error_code='network-failed' WHERE attachment_id=?`).run(id);
    expect(readAccountContent(db, issueRequest).issues.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ recordId: record.id, mediaUnavailableCount: 1, mediaFailureCode: null }),
      ]),
    );
  } finally {
    db.close();
  }
});
import { runGmailSource } from '../../main/gmailSourceDriver';
import { createGmailFixture, FIXTURE_SELF_EMAIL, defaultFixtureMessages } from '../../connectors/gmail/test-fixtures';
it('inspects over 100 source records with stable cursor ties and retained offline reads', async () => {
  const db = open(':memory:');
  try {
    const base = defaultFixtureMessages()[0]!;
    const fixture = createGmailFixture({
      messages: Array.from({ length: 125 }, (_, i) => ({
        ...base,
        id: `message${i}`,
        internalDate: Date.now() - 60000,
      })),
      pageSize: 25,
    });
    const client = fixture.client();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    const first = listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 100 });
    const next = listInspectedContent(db, {
      source: 'gmail',
      accountId: account.id,
      limit: 100,
      cursor: first.nextCursor!,
    });
    expect(first.rows).toHaveLength(100);
    expect(next.rows).toHaveLength(25);
    expect(next.nextCursor).toBeNull();
    expect(new Set([...first.rows, ...next.rows].map((r) => r.id)).size).toBe(125);
    expect(first.rows[0]).not.toHaveProperty('bodyMd');
    expect(inspectContent(db, first.rows[0]!.id)?.bodyMd).toContain('Thursday');
    expect(inspectContent(db, first.rows[0]!.id)?.bodyFormat).toBe('html');
    setSourceEnabled(db, account.id, false);
    expect(inspectContent(db, first.rows[0]!.id)?.enabled).toBe(false);
    expect(inspectionSummaries(db).find((s) => s.accountId === account.id)?.count).toBe(125);
    const retained = readAccountContent(db, { brand: 'google', key: `key:${FIXTURE_SELF_EMAIL}`, limit: 25 });
    expect(retained.state).toBe('retained');
    expect(retained.page.rows).toHaveLength(25);
    expect(retained.summaries[0]).toMatchObject({ enabled: false, count: 125 });
    for (const cursor of ['1junk|id', 'NaN|id', '123|', '-0|id'])
      expect(() => listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 100, cursor })).toThrow();
    expect(() => listInspectedContent(db, { source: 'imessage', accountId: account.id, limit: 10 })).toThrow(
      'account-mismatch',
    );
    removeGmailSourceData(db, account.id);
    expect(inspectContent(db, first.rows[0]!.id)).toBeNull();
    expect(readAccountContent(db, { brand: 'google', key: `key:${FIXTURE_SELF_EMAIL}`, limit: 25 }).state).toBe(
      'pending-removal',
    );
  } finally {
    db.close();
  }
});

it('routes a card-only Apple account without making a Content record', () => {
  const db = open(':memory:');
  try {
    const card = ensureSourceAccount(db, 'apple-contacts', 'device-contacts');
    const result = readAccountContent(db, { brand: 'apple', key: 'key:device-contacts', limit: 25 });
    expect(result.state).toBe('available');
    expect(result.sources).toEqual([]);
    expect(result.cards).toEqual([{ source: 'apple-contacts', accountId: card.id }]);
    expect(result.page.rows).toEqual([]);
  } finally {
    db.close();
  }
});

it('reads only exact group members and hides out-of-mode accounts', () => {
  const db = open(':memory:');
  try {
    const work = ensureSourceAccount(db, 'gmail', 'work-id', 'Same name');
    const personal = ensureSourceAccount(db, 'gmail', 'personal-id', 'Same name');
    seedRecord(db, 'gmail', 'work-message', { accountId: work.id });
    seedRecord(db, 'gmail', 'personal-message', { accountId: personal.id });
    const request = { brand: 'google' as const, key: 'key:work-id', limit: 25 };
    expect(readAccountContent(db, request).accounts).toEqual(
      expect.arrayContaining([
        { key: 'key:work-id', label: 'Same name' },
        { key: 'key:personal-id', label: 'Same name' },
      ]),
    );
    expect(readAccountContent(db, request).page.rows.map((row) => row.id)).toEqual(['gmail:work-message']);
    expect(inspectContent(db, 'gmail:work-message', { scope: request })?.accountId).toBe(work.id);
    expect(inspectContent(db, 'gmail:work-message', { scope: { ...request, key: 'key:personal-id' } })).toBeNull();
    expect(readAccountContent(db, { ...request, key: 'work-id' }).state).toBe('missing');
    setAccountKind(db, work.id, 'work');
    setAccountMode(db, 'personal');
    expect(readAccountContent(db, request)).toMatchObject({ state: 'outside-mode', page: { rows: [] } });
    expect(inspectContent(db, 'gmail:work-message', { scope: request })).toBeNull();
  } finally {
    db.close();
  }
});

it('pages only issue records in the exact account and invalidates a changed group cursor', () => {
  const db = open(':memory:');
  try {
    const work = ensureSourceAccount(db, 'gmail', 'issue-work');
    const other = ensureSourceAccount(db, 'gmail', 'issue-other');
    for (const key of ['one', 'two', 'empty']) seedRecord(db, 'gmail', key, { accountId: work.id });
    seedRecord(db, 'gmail', 'neighbor', { accountId: other.id });
    db.prepare("UPDATE gmail_messages SET body_status='failed' WHERE record_id IN (?, ?, ?)").run(
      'gmail:one',
      'gmail:two',
      'gmail:neighbor',
    );
    db.prepare("UPDATE gmail_messages SET body_status='source-empty' WHERE record_id=?").run('gmail:empty');
    db.prepare('UPDATE gmail_messages SET title=?, timestamp=? WHERE record_id=?').run(
      'Local subject',
      1_700_000_000_000,
      'gmail:one',
    );
    const request = { brand: 'google' as const, key: 'key:issue-work', limit: 1 };
    const first = readAccountContent(db, request).issues;
    expect(first.total).toBe(2);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]?.recordId).not.toBe('gmail:neighbor');
    expect(first.nextCursor).toBeTruthy();
    const second = readAccountContent(db, { ...request, issueCursor: first.nextCursor! }).issues;
    expect(second.rows).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.rows, ...second.rows].map((row) => row.recordId)).size).toBe(2);
    expect([...first.rows, ...second.rows].find((row) => row.recordId === 'gmail:one')).toMatchObject({
      title: 'Local subject',
      timestamp: 1_700_000_000_000,
    });
    expect(() =>
      readAccountContent(db, { ...request, key: 'key:issue-other', issueCursor: first.nextCursor! }),
    ).toThrow('invalid-cursor');
  } finally {
    db.close();
  }
});

it('lists accounts from the same brand even when their grants do not overlap', () => {
  const db = open(':memory:');
  try {
    ensureSourceAccount(db, 'gmail', 'mail-only');
    ensureSourceAccount(db, 'google-calendar', 'calendar-only');
    expect(
      readAccountContent(db, { brand: 'google', key: 'key:mail-only', limit: 1 }).accounts.map((a) => a.key),
    ).toEqual(expect.arrayContaining(['key:mail-only', 'key:calendar-only']));
  } finally {
    db.close();
  }
});

it('pages all eligible sources without duplicate rows and rejects a changed membership cursor', () => {
  const db = open(':memory:');
  try {
    const mail = ensureSourceAccount(db, 'gmail', 'shared-id');
    const calendar = ensureSourceAccount(db, 'google-calendar', 'shared-id');
    for (let i = 0; i < 4; i++) {
      seedRecord(db, 'gmail', `mail-${i}`, { accountId: mail.id });
      seedRecord(db, 'google-calendar', `event-${i}`, { accountId: calendar.id });
    }
    const request = { brand: 'google' as const, key: 'key:shared-id', limit: 3 };
    const first = readAccountContent(db, request);
    expect(first.sources).toEqual(expect.arrayContaining(['gmail', 'google-calendar']));
    db.pragma('reverse_unordered_selects=ON');
    expect(() => readAccountContent(db, { ...request, cursor: first.page.nextCursor! })).not.toThrow();
    db.pragma('reverse_unordered_selects=OFF');
    const ids = [...first.page.rows.map((row) => row.id)];
    let cursor = first.page.nextCursor;
    for (let page = 0; cursor && page < 10; page++) {
      const next = readAccountContent(db, { ...request, cursor });
      ids.push(...next.page.rows.map((row) => row.id));
      cursor = next.page.nextCursor;
    }
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
    const grant = ensureSourceAccount(db, 'google-drive', 'shared-id');
    expect(grant.id).toBeTruthy();
    expect(() => readAccountContent(db, { ...request, cursor: first.page.nextCursor! })).toThrow('invalid-cursor');
  } finally {
    db.close();
  }
});

it('keeps SQLite BINARY order for tied punctuation and case IDs across scoped pages', () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'gmail', 'binary-order');
    for (const key of ['a', 'A', 'a-', 'a_', 'a.']) seedRecord(db, 'gmail', key, { accountId: account.id });
    db.prepare('UPDATE gmail_messages SET timestamp=? WHERE account_id=?').run(1_700_000_000_000, account.id);
    const expected = listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 25 }).rows.map(
      (row) => row.id,
    );
    const request = { brand: 'google' as const, key: 'key:binary-order', limit: 2 };
    const actual: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page: InspectionPage = readAccountContent(db, { ...request, ...(cursor ? { cursor } : {}) }).page;
      actual.push(...page.rows.map((row) => row.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(actual).toEqual(expected);
  } finally {
    db.close();
  }
});
it("lists a Gmail account until its deletion is pending, and refuses another source's account", async () => {
  const db = open(':memory:');
  try {
    const fixture = createGmailFixture({});
    const client = fixture.client();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    const request = { source: 'gmail' as const, accountId: account.id, limit: 10 };
    expect(listInspectedContent(db, request).rows.length).toBeGreaterThan(0);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
    expect(listInspectedContent(db, request)).toEqual({ rows: [], nextCursor: null });
    const other = ensureSourceAccount(db, 'imessage', 'other');
    expect(() => listInspectedContent(db, { source: 'gmail', accountId: other.id, limit: 10 })).toThrow(
      'account-mismatch',
    );
  } finally {
    db.close();
  }
});

it('counts stored and incomplete Gmail bodies without reading a body (move-list-reads-off-main)', () => {
  const db = open(':memory:');
  try {
    for (let i = 0; i < 8; i++) seedRecord(db, 'gmail', `m${i}`);
    const statuses = ['ok', 'ok', 'partial', 'not-downloaded', 'failed', 'encrypted', 'source-empty', 'ok'];
    const ids = (
      db.prepare('SELECT record_id id FROM gmail_messages ORDER BY record_id').all() as { id: string }[]
    ).map((r) => r.id);
    ids.forEach((id, i) =>
      db.prepare('UPDATE gmail_messages SET normalized_status=? WHERE record_id=?').run(statuses[i], id),
    );
    const account = (db.prepare('SELECT account_id a FROM gmail_messages LIMIT 1').get() as { a: string }).a;
    // The same numbers the old single query gave.
    const old = db
      .prepare(
        "SELECT count(*) count,coalesce(sum(normalized_status IN ('not-downloaded','partial','failed')),0) pendingBodies FROM gmail_messages WHERE account_id=?",
      )
      .get(account);
    expect(gmailBodyCounts(db, account)).toEqual(old);
    expect(gmailBodyCounts(db, account)).toEqual({ count: 8, pendingBodies: 3 });
    const plan = (sql: string): string =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(account) as { detail: string }[]).map((r) => r.detail).join(' | ');
    const stored = plan('SELECT count(*) n FROM gmail_messages WHERE account_id=?');
    const incomplete = plan(
      "SELECT count(*) n FROM gmail_messages WHERE account_id=? AND normalized_status IN ('not-downloaded','partial','failed')",
    );
    expect(stored).toMatch(/COVERING INDEX/);
    expect(incomplete).toMatch(/INDEX gmail_messages_incomplete/);
    for (const detail of [stored, incomplete]) expect(detail).not.toMatch(/SCAN gmail_messages(?! USING)/);
  } finally {
    db.close();
  }
});
