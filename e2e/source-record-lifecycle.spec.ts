import { createAskLab } from './helpers/askLab';
import { adoptTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
/**
 * retain-deleted-source-records, plan section 11: the retained record lifecycle end to end, on owned temporary
 * profiles and a temporary copy of the checked-in Obsidian fixture vault (BRIEF_OBSIDIAN_FIXTURE=<copy>, the existing
 * dev-only fixture transport). Obsidian is the fixture whose source evidence a test can change: editing a note is a new
 * acquired version, and removing it from the vault is the source's own deletion proof (a complete walk that no longer
 * finds it).
 *
 * Ask runs for real (askSend → the tool loop → Brief's MCP tools → saved evidence → replay) against a scripted
 * OpenAI-compatible server on loopback, reached as the user's Ollama through the test-only BRIEF_OLLAMA_ORIGIN. No
 * model stub ships in the app (D57) and no product flag is added: the scripted server lives
 * in this test process only. It answers like a model that searches, reads the record and quotes it, and it records
 * every request Brief sends, so the test can prove what reached the provider after Delete from Brief.
 *
 * Covered (docs/validation/source-record-lifecycle.md): versions across an edit, Deleted at source in Search, Content
 * and a new Ask answer, Cancel, Delete from Brief with complete cleanup, old answers' prose unchanged with Deleted from
 * Brief citations, no purged evidence in a later provider request, restart, reimport suppression beside a current
 * sibling, and account Keep then Delete.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import {
  mkdirSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import {
  ScriptedModel as ScriptedLoopbackModel,
  text,
  toolCall,
  type ChatMessageWire,
  type ChatRequest,
  type Reply,
} from './helpers/scriptedModel';

const SEED = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');
/** Words only the note's versions hold. Questions never contain them; only answers may quote them. */
const KEYWORD = 'wombatledger';
const V1 = 'meet the ferry crew at Quarrypier';
const V2 = 'meet the ferry crew at Halyarddock';
const NOTE_PATH = 'Projects/Lifecycle note.md';
const SIBLING_PATH = 'Projects/Ledger sibling.md';
const note = (phrase: string): string => `# Lifecycle note\n\nThe ${KEYWORD} plan: ${phrase} at nine.\n`;

/**
 * A scripted model behind Ollama's wire format (e2e/helpers/scriptedModel.ts): a tool request searches for the
 * keyword, reads the target record when the search returned it, then answers by quoting whichever known phrase the
 * tool results actually carried (and the Deleted at source label when a tool gave it). It never invents text.
 */
class ScriptedModel extends ScriptedLoopbackModel {
  target: string | null = null;

  constructor() {
    super();
    this.script((body) => this.reply(body));
  }

  private reply(body: ChatRequest): Reply {
    if (!body.tools?.length) return text('Lifecycle question');
    const messages = body.messages;
    const last = messages.at(-1);
    if (last?.role === 'user') return toolCall('search', { query: KEYWORD });
    const previous = [...messages].reverse().find((m) => m.role === 'assistant' && m.tool_calls?.length);
    const tool = previous?.tool_calls?.[0]?.function.name;
    const results = this.turnResults(messages);
    if (tool === 'search' && this.target && (last?.content ?? '').includes(this.target))
      return toolCall('get_record', { ids: [this.target] });
    return text(this.answer(results));
  }

  /** The tool results of the current question: every tool message after its last user message. */
  private turnResults(messages: ChatMessageWire[]): string {
    const start = messages.map((m) => m.role).lastIndexOf('user');
    return messages
      .slice(start + 1)
      .filter((m) => m.role === 'tool')
      .map((m) => m.content ?? '')
      .join('\n');
  }

  private answer(results: string): string {
    const phrase = [V1, V2].find((p) => results.includes(p));
    if (!phrase || !this.target) return 'That note is not available to me.';
    const label = results.includes('Deleted at source')
      ? ' Its source marks it Deleted at source, so this is what Brief kept, not the current vault.'
      : '';
    return `The note says “${phrase}” {{cite:content:${this.target}}}.${label}`;
  }
}

/** Every file of the vault with its bytes: Brief only ever reads it. */
function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = join(root, rel, name),
        s = statSync(path);
      if (s.isDirectory()) walk(join(rel, name));
      else out.push(`${join(rel, name)} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
    }
  };
  walk('');
  return out;
}

/** One owned profile, vault copy and app. */
function harness(dir: string, model: ScriptedModel) {
  const vault = join(dir, 'Fixture Vault');
  const dbPath = join(dir, 'profile', 'brief.db');
  const read = <T>(fn: (db: Database.Database) => T): T => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const one = <T>(sql: string, ...args: unknown[]): T | undefined =>
    read((db) => db.prepare(sql).get(...args) as T | undefined);
  const n = (sql: string, ...args: unknown[]): number => one<{ n: number }>(sql, ...args)?.n ?? 0;
  /** Regular tables (not full-text index internals) whose text columns hold `word`, as `table.column`. */
  const tablesHolding = (word: string): string[] =>
    read((db) => {
      const tables = db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string; sql: string | null }>;
      const virtual = tables.filter((t) => /^CREATE VIRTUAL/i.test(t.sql ?? '')).map((t) => t.name);
      const out: string[] = [];
      for (const { name, sql } of tables) {
        if (/^CREATE VIRTUAL/i.test(sql ?? '')) continue;
        // FTS5/vec shadow tables keep deleted tokens in index segments until a merge; Brief promises removal from its
        // retained storage and evidence access, not forensic erasure of index pages (design Decision 5).
        if (virtual.some((v) => name.startsWith(`${v}_`))) continue;
        const columns = db.prepare(`SELECT name, type FROM pragma_table_info(?)`).all(name) as Array<{
          name: string;
          type: string;
        }>;
        for (const c of columns) {
          if (/BLOB/i.test(c.type)) continue;
          const hit = db
            .prepare(`SELECT 1 FROM "${name}" WHERE CAST("${c.name}" AS TEXT) LIKE ? LIMIT 1`)
            .get(`%${word}%`);
          if (hit) out.push(`${name}.${c.name}`);
        }
      }
      return out;
    });
  let app: ElectronApplication | undefined;
  let page: Page;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${join(dir, 'profile')}`],
      timeout: 30_000,
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: '',
        LLMAPI_API_KEY: '',
        BRIEF_OBSIDIAN_FIXTURE: vault,
        BRIEF_OLLAMA_ORIGIN: model.url,
      },
    });
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const close = async (): Promise<void> => {
    await app?.close();
    app = undefined;
  };
  const summary = () =>
    page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'obsidian'));
  /** One complete walk of the vault, run now (Reconnect). */
  const nextCheck = async (): Promise<void> => {
    const before = (await summary())?.lastSuccess ?? 0;
    await page.evaluate(() => window.brief.connectConnector('obsidian'));
    await expect.poll(async () => (await summary())?.lastSuccess ?? 0, { timeout: 30_000 }).toBeGreaterThan(before);
  };
  const connect = async (): Promise<void> => {
    await openSettings(page, 'obsidian');
    await page.getByTestId('add-obsidian-vault').click();
    await expect.poll(async () => (await summary())?.count ?? 0, { timeout: 60_000 }).toBeGreaterThan(0);
  };
  const idOf = (path: string): string | null =>
    one<{ id: string }>('SELECT record_id id FROM obsidian_notes WHERE path=?', path)?.id ?? null;
  /** The record's Search hit state, or null when Search does not return it. */
  const hitState = (recordId: string): Promise<string | null> =>
    page.evaluate(
      async ({ q, id }) =>
        ((await window.brief.search(q)).sourceHits ?? []).find((h) => h.recordId === id)?.sourceStatus.state ?? null,
      { q: KEYWORD, id: recordId },
    );
  /** One Ask question through the window's own IPC, settled. */
  const ask = async (
    question: string,
    follow?: { chatId: string; parentMessageId: string },
  ): Promise<{ chatId: string; messageId: string; content: string; status: string }> => {
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'ollama' } }));
    const sent = await page.evaluate(
      (a) =>
        window.brief.askSend({
          chatId: a.follow?.chatId ?? null,
          parentMessageId: a.follow?.parentMessageId ?? null,
          question: a.question,
        }),
      { question, follow: follow ?? null },
    );
    let settled = { status: 'streaming', content: '' };
    await expect
      .poll(
        async () => {
          const view = await page.evaluate((id) => window.brief.getChat(id), sent.chatId);
          const message = view?.messages.find((m) => m.id === sent.assistantMessageId);
          settled = { status: message?.status ?? 'missing', content: message?.content ?? '' };
          return settled.status;
        },
        { timeout: 60_000 },
      )
      .not.toBe('streaming');
    return { chatId: sent.chatId, messageId: sent.assistantMessageId, ...settled };
  };
  const chat = (chatId: string) => page.evaluate((id) => window.brief.getChat(id), chatId);
  return {
    vault,
    launch,
    close,
    connect,
    nextCheck,
    idOf,
    hitState,
    ask,
    chat,
    n,
    one,
    tablesHolding,
    get page() {
      return page;
    },
  };
}

test.describe('retained source record lifecycle (Obsidian fixture, scripted Ask provider)', () => {
  const model = new ScriptedModel();
  test.beforeAll(async () => model.start());
  test.afterAll(async () => model.stop());

  test('versions, Deleted at source and individual suppression survives account Delete and recreation while an unpurged sibling imports afresh', async () => {
    test.setTimeout(420_000);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-record-lifecycle-')));
    const h = harness(dir, model);
    cpSync(SEED, h.vault, { recursive: true });
    writeFileSync(join(h.vault, NOTE_PATH), note(V1));
    writeFileSync(join(h.vault, SIBLING_PATH), `# Ledger sibling\n\nThe ${KEYWORD} sibling stays current.\n`);
    try {
      const page = await h.launch();

      // ── Import a unique record ──────────────────────────────────────────────
      await h.connect();
      const id = h.idOf(NOTE_PATH)!;
      const sibling = h.idOf(SIBLING_PATH)!;
      expect(id).toBeTruthy();
      model.target = id;
      await expect.poll(() => h.hitState(id), { timeout: 60_000 }).toBe('current');

      // ── Ask about it (answer 1 quotes version 1) ────────────────────────────
      const a1 = await h.ask(`What does my ${KEYWORD} note say?`);
      expect(a1.status, 'answer 1 settled').toBe('complete');
      expect(a1.content).toContain(V1);
      expect(a1.content).toContain(`{{cite:content:${id}}}`);

      // ── Edit at the source, Ask again (answer 2 quotes version 2) ───────────
      writeFileSync(join(h.vault, NOTE_PATH), note(V2));
      await h.nextCheck();
      await expect
        .poll(() =>
          h.n('SELECT count(*) n FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', id),
        )
        .toBe(2);
      await expect
        .poll(
          () =>
            page.evaluate(
              async (q) => ((await window.brief.search(q)).sourceHits ?? []).map((x) => x.recordId),
              'Halyarddock',
            ),
          { timeout: 60_000 },
        )
        .toContain(id);
      const a2 = await h.ask(`And now, what does my ${KEYWORD} note say?`);
      expect(a2.status).toBe('complete');
      expect(a2.content).toContain(V2);
      // Answer 1's evidence is the version it was sent: the edit never rewrites it (UAT-19).
      const chat1 = await h.chat(a1.chatId);
      const copy1 = chat1!.items.find((i) => i.contentId === id)!;
      expect(copy1.lifecycle ?? 'current').toBe('current');
      expect(JSON.stringify(chat1!.toolCalls.map((c) => c.resultText))).toContain(V1);
      expect(JSON.stringify(chat1!.toolCalls.map((c) => c.resultText))).not.toContain(V2);

      // ── Source deletion: removed from the vault, proven by the next complete walk ──
      rmSync(join(h.vault, NOTE_PATH));
      await h.nextCheck();
      await expect.poll(() => h.hitState(id), { timeout: 60_000 }).toBe('deleted-at-source');
      expect(
        h.one<{ state: string; deletion_reason: string }>(
          'SELECT state, deletion_reason FROM source_record_lifecycle WHERE record_id=?',
          id,
        ),
      ).toEqual({ state: 'deleted-at-source', deletion_reason: 'missing-from-vault' });
      expect(
        h.n('SELECT count(*) n FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', id),
      ).toBe(2);
      // Search shows it once, labelled; the sibling stays current.
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, KEYWORD);
      await expect(page.getByTestId('source-status').filter({ hasText: 'Deleted at source' })).toHaveCount(1, {
        timeout: 30_000,
      });
      expect(await h.hitState(sibling)).toBe('current');
      // Content keeps the record readable, labelled, at its last acquired version.
      await page.evaluate((rid) => {
        location.hash = `#/content/${encodeURIComponent(rid)}`;
      }, id);
      await expect(page.getByTestId('source-status-note')).toContainText('Deleted at source');
      await expect(page.getByTestId('content-body-md')).toContainText('Halyarddock');

      // ── A new Ask answer uses it, labelled historical ───────────────────────
      const a3 = await h.ask(`Is my ${KEYWORD} note still there?`);
      expect(a3.status).toBe('complete');
      expect(a3.content).toContain(V2);
      expect(a3.content).toContain('Deleted at source');
      expect(JSON.stringify((await h.chat(a3.chatId))!.toolCalls.map((c) => c.resultText))).toContain(
        'Deleted at source',
      );

      // ── Cancel changes nothing ──────────────────────────────────────────────
      await page.evaluate((rid) => {
        location.hash = `#/content/${encodeURIComponent(rid)}`;
      }, id);
      await page.getByTestId('record-more').click();
      await page.getByTestId('source-record-delete').click();
      const dialog = page.getByTestId('source-record-delete-dialog');
      await expect(dialog.getByTestId('source-record-delete-scope')).toContainText('2 retained versions');
      await expect(dialog).toContainText('Saved questions and answers remain');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('record-more')).toBeFocused();
      expect(await h.hitState(id)).toBe('deleted-at-source');
      expect(h.one<{ state: string }>('SELECT state FROM source_record_lifecycle WHERE record_id=?', id)?.state).toBe(
        'deleted-at-source',
      );
      expect(h.n('SELECT count(*) n FROM source_record_purges')).toBe(0);
      expect(h.n('SELECT count(*) n FROM source_record_suppressions')).toBe(0);

      // ── Confirm Delete from Brief ───────────────────────────────────────────
      const prose = (await Promise.all([a1, a2, a3].map((a) => h.chat(a.chatId)))).map((v) =>
        v!.messages.map((m) => [m.id, m.content]),
      );
      await page.getByTestId('record-more').click();
      await page.getByTestId('source-record-delete').click();
      await dialog.getByTestId('source-record-delete-confirm').click();
      await expect(page.getByRole('heading', { level: 1, name: 'Deleted from Brief' })).toBeFocused();
      await expect(page.getByTestId('source-record-purge-status')).toHaveAttribute('data-status', 'complete', {
        timeout: 60_000,
      });
      expect(await h.hitState(id)).toBeNull();
      expect(await h.hitState(sibling)).toBe('current');
      expect(h.one<{ state: string }>('SELECT state FROM source_record_lifecycle WHERE record_id=?', id)?.state).toBe(
        'deleted-from-brief',
      );
      expect(h.n('SELECT count(*) n FROM source_record_versions WHERE record_id=?', id)).toBe(0);
      expect(h.n('SELECT count(*) n FROM source_record_suppressions')).toBeGreaterThan(0);
      // The note's words survive only in the generated answers' prose (the accepted boundary).
      for (const word of ['Quarrypier', 'Halyarddock'])
        await expect.poll(() => h.tablesHolding(word), { timeout: 60_000 }).toEqual(['chat_messages.content']);

      // ── Old answers: prose unchanged, citations Deleted from Brief ──────────
      for (const [index, a] of [a1, a2, a3].entries()) {
        const view = (await h.chat(a.chatId))!;
        expect(view.messages.map((m) => [m.id, m.content])).toEqual(prose[index]);
        const copy = view.items.find((i) => i.contentId === id)!;
        expect(copy.lifecycle).toBe('deleted-from-brief');
        expect(copy.entry.title ?? '').not.toContain('Lifecycle');
        const results = JSON.stringify(view.toolCalls.map((c) => c.resultText));
        expect(results).not.toContain('Quarrypier');
        expect(results).not.toContain('Halyarddock');
        expect(view.toolCalls.some((c) => (c.purgedRecordIds ?? []).includes(id))).toBe(true);
      }
      await page.evaluate((chatId) => {
        location.hash = `/ask/${encodeURIComponent(chatId)}`;
      }, a1.chatId);
      await expect(page.locator('.ask-answer__text').first()).toContainText(V1);
      await page.locator('a.citation-chip').first().hover();
      await expect(page.getByTestId('citation-preview-purged')).toContainText('Deleted from Brief');
      await expect(page.getByTestId('citation-preview')).not.toContainText('Lifecycle note');
      // Activating the citation opens no source content and no fallback copy (UAT-18).
      await page.locator('a.citation-chip').first().click();
      await expect(page.getByTestId('ask-thread-purged')).toBeVisible();
      // Rendered text only: the Assistant list, hidden while a thread is open, keeps the old answers' prose previews
      // (the accepted boundary above).
      await expect(page.locator('body')).not.toContainText('Halyarddock', { useInnerText: true });
      await expect(page.getByTestId('content-media')).toHaveCount(0);

      // ── A follow-up in an old chat sends no purged evidence to the provider ─
      const from = model.requests.length;
      const a4 = await h.ask(`Quote my ${KEYWORD} note again.`, {
        chatId: a3.chatId,
        parentMessageId: a3.messageId,
      });
      expect(a4.status).toBe('complete');
      expect(a4.content).toBe('That note is not available to me.');
      const sentAfter = model.requests.slice(from);
      expect(sentAfter.length).toBeGreaterThan(0);
      for (const request of sentAfter) {
        const toolText = request.messages
          .filter((m) => m.role === 'tool')
          .map((m) => m.content ?? '')
          .join('\n');
        expect(toolText).not.toContain('Quarrypier');
        expect(toolText).not.toContain('Halyarddock');
      }

      // ── Restart: still Deleted from Brief ───────────────────────────────────
      await h.close();
      const again = await h.launch();
      expect(await h.hitState(id)).toBeNull();
      expect((await h.chat(a1.chatId))!.items.find((i) => i.contentId === id)?.lifecycle).toBe('deleted-from-brief');
      await again.evaluate((rid) => {
        location.hash = `#/content/${encodeURIComponent(rid)}`;
      }, id);
      await expect(again.getByRole('heading', { name: 'Deleted from Brief' })).toBeVisible();

      // ── Reimport: the note reappears in the vault; Brief does not take it back ──
      writeFileSync(join(h.vault, NOTE_PATH), note(V2));
      await h.nextCheck();
      await h.nextCheck();
      expect(h.idOf(NOTE_PATH)).toBeNull();
      expect(await h.hitState(id)).toBeNull();
      expect(h.n('SELECT count(*) n FROM obsidian_files WHERE path=?', NOTE_PATH)).toBe(0);
      expect(h.one<{ state: string }>('SELECT state FROM source_record_lifecycle WHERE record_id=?', id)?.state).toBe(
        'deleted-from-brief',
      );
      expect(await h.hitState(sibling)).toBe('current');
      // WS-09 E02-8: a per-record suppression outlives account-row removal.
      // Account Delete itself must not suppress the unrelated sibling.
      const account = h.one<{ id: string }>("SELECT id FROM source_accounts WHERE source='obsidian'")!.id;
      const disconnected = await h.page.evaluate(
        (accountId) => window.brief.disconnectConnector('obsidian', { retention: 'delete', accountId }),
        account,
      );
      expect(disconnected.status, disconnected.error).toBe('not-connected');
      await expect.poll(() => h.n('SELECT count(*) n FROM obsidian_notes'), { timeout: 60_000 }).toBe(0);
      await h.close();
      await h.launch();
      await h.connect();
      await h.nextCheck();
      expect(h.idOf(NOTE_PATH)).toBeNull();
      const freshSibling = h.idOf(SIBLING_PATH)!;
      expect(freshSibling).toBeTruthy();
      expect(freshSibling).not.toBe(sibling);
      await expect.poll(() => h.hitState(freshSibling), { timeout: 60_000 }).toBe('current');
      for (const [index, answer] of [a1, a2, a3].entries()) {
        const view = (await h.chat(answer.chatId))!;
        // a3 acquired one explicit follow-up after the saved snapshot above.
        expect(
          view.messages
            .filter((m) => prose[index]!.some(([messageId]) => messageId === m.id))
            .map((m) => [m.id, m.content]),
        ).toEqual(prose[index]);
        expect(view.items.find((item) => item.contentId === id)?.lifecycle).toBe('deleted-from-brief');
      }
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('account Keep retains the record and its Ask evidence; a later Delete removes both', async () => {
    test.setTimeout(300_000);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-record-lifecycle-account-')));
    const h = harness(dir, model);
    cpSync(SEED, h.vault, { recursive: true });
    writeFileSync(join(h.vault, NOTE_PATH), note(V1));
    try {
      const page = await h.launch();
      await h.connect();
      const id = h.idOf(NOTE_PATH)!;
      model.target = id;
      await expect.poll(() => h.hitState(id), { timeout: 60_000 }).toBe('current');
      const answer = await h.ask(`What does my ${KEYWORD} note say?`);
      expect(answer.status).toBe('complete');
      expect(answer.content).toContain(V1);
      const accountId = h.one<{ id: string }>("SELECT id FROM source_accounts WHERE source='obsidian'")!.id;
      const before = snapshot(h.vault);

      // Keep: acquisition stops; the record, its versions and the answer's evidence stay.
      const kept0 = await page.evaluate(
        (account) => window.brief.disconnectConnector('obsidian', { retention: 'keep', accountId: account }),
        accountId,
      );
      expect(kept0.status, kept0.error).toBe('not-connected');
      // Settled: the account is disabled and no retention operation is pending.
      await expect
        .poll(
          () =>
            h.n(
              "SELECT count(*) n FROM source_connections c WHERE c.account_id=? AND c.enabled=0 AND NOT EXISTS (SELECT 1 FROM source_retention_operations o WHERE o.source='obsidian' AND o.stage<>'complete')",
              accountId,
            ),
          { timeout: 30_000 },
        )
        .toBe(1);
      expect(h.n('SELECT count(*) n FROM source_record_versions WHERE record_id=?', id)).toBe(1);
      expect(await h.hitState(id)).toBe('current');
      const kept = (await h.chat(answer.chatId))!;
      expect(kept.items.find((i) => i.contentId === id)?.lifecycle ?? 'current').toBe('current');
      expect(JSON.stringify(kept.toolCalls.map((c) => c.resultText))).toContain('Quarrypier');

      // Delete the kept data later: versions, typed rows and Ask evidence go; the answer's prose stays.
      const deleted = await page.evaluate(
        (account) => window.brief.deleteSourceData('obsidian', { accountId: account }),
        accountId,
      );
      expect(deleted.status, deleted.error).toBe('not-connected');
      await expect.poll(() => h.n('SELECT count(*) n FROM obsidian_notes'), { timeout: 60_000 }).toBe(0);
      await expect
        .poll(() => h.n('SELECT count(*) n FROM source_record_versions WHERE record_id=?', id), { timeout: 60_000 })
        .toBe(0);
      expect(await h.hitState(id)).toBeNull();
      const after = (await h.chat(answer.chatId))!;
      expect(after.messages.map((m) => m.content)).toEqual(kept.messages.map((m) => m.content));
      expect(after.items.find((i) => i.contentId === id)?.lifecycle).toBe('deleted-from-brief');
      expect(JSON.stringify(after.toolCalls.map((c) => c.resultText))).not.toContain('Quarrypier');
      await expect.poll(() => h.tablesHolding('Quarrypier'), { timeout: 60_000 }).toEqual(['chat_messages.content']);
      await page.evaluate((chatId) => {
        location.hash = `/ask/${encodeURIComponent(chatId)}`;
      }, answer.chatId);
      await expect(page.locator('.ask-answer__text').first()).toContainText(V1);
      await page.locator('a.citation-chip').first().hover();
      await expect(page.getByTestId('citation-preview-purged')).toContainText('Deleted from Brief');
      // The vault was only ever read.
      expect(snapshot(h.vault)).toEqual(before);

      // An explicit reconnect imports the vault afresh (account Delete suppresses no individual note), while the old
      // answer's citation stays Deleted from Brief.
      await h.connect();
      await expect.poll(() => h.idOf(NOTE_PATH), { timeout: 60_000 }).not.toBeNull();
      const fresh = h.idOf(NOTE_PATH)!;
      expect(fresh).not.toBe(id);
      await expect.poll(() => h.hitState(fresh), { timeout: 60_000 }).toBe('current');
      expect((await h.chat(answer.chatId))!.items.find((i) => i.contentId === id)?.lifecycle).toBe(
        'deleted-from-brief',
      );
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('Ask sends the next meeting per series, an explicit schedule, and historical evidence on the same chat', async () => {
  test.setTimeout(150_000);
  const lab = await createAskLab();
  try {
    const profile = join(lab.dir, 'profile');
    mkdirSync(profile);
    adoptTestProfile(profile);
    const titles = ['Cedar review first', 'Cedar review later', 'Cedar interview'];
    await seedRetainedAppleFixtures(profile, {
      contacts: true,
      upcomingContactEvents: true,
      eventTitles: titles,
      eventSeriesIds: ['cedar', 'cedar', null],
    });
    const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const to = new Date(Date.now() + 10 * 86_400_000).toISOString();
    lab.model.script((req) => {
      if (!req.tools?.length) return text('Cedar schedule');
      const last = req.messages.at(-1);
      if (last?.role === 'tool') return text('Checked the meetings.');
      if (last?.content?.includes('discuss')) return toolCall('list_records', { from, sources: ['apple-calendar'] });
      return toolCall('calendar_range', { from, to, title: 'Cedar' });
    });
    const page = await lab.launch();
    await lab.selectBackend('ollama');
    await expect
      .poll(() => lab.count("SELECT count(*) n FROM rag_documents WHERE kind='apple-calendar'"), { timeout: 30_000 })
      .toBe(3);
    const contact = await page.evaluate(() =>
      window.brief.createContact({
        name: 'Anna Lopez',
        identities: [{ kind: 'email', value: 'anna@example.com', placement: 'move' }],
      }),
    );
    const ask = async (question: string, chatId: string | null, parentMessageId: string | null, mention = false) => {
      const start = lab.model.requests.length;
      const sent = await page.evaluate((args) => window.brief.askSend(args), {
        question,
        chatId,
        parentMessageId,
        ...(mention ? { mention: { contactId: contact.contactId, start: 0, end: 11 } } : {}),
      });
      expect(await lab.settled(sent.assistantMessageId)).toBe('complete');
      return { sent, requests: lab.model.requests.slice(start).filter((r) => r.tools?.length) };
    };
    const next = await ask('What Cedar meetings are coming up?', null, null);
    expect(next.requests.at(-1)?.messages.at(-1)?.content).toContain(titles[0]!);
    expect(next.requests.at(-1)?.messages.at(-1)?.content).not.toContain(titles[1]!);
    expect(next.requests.at(-1)?.messages.at(-1)?.content).toContain(titles[2]!);
    const full = await ask('Show my full meeting schedule for the upcoming week.', null, null);
    expect(full.requests.at(-1)?.messages.at(-1)?.content).toContain(titles[1]!);
    const past = await ask(
      '@Anna Lopez what did we discuss about Cedar over the last 3 days?',
      full.sent.chatId,
      full.sent.assistantMessageId,
      true,
    );
    const firstUser = past.requests[0]?.messages.at(-1)?.content ?? '';
    const mention = firstUser.match(/<contact_mention>\n(.*?)\n<\/contact_mention>/)?.[1];
    expect(JSON.parse(mention ?? 'null')).toEqual({ contactId: contact.contactId, name: 'Anna Lopez' });
    for (const req of past.requests)
      for (const msg of req.messages.filter((m) => m.role === 'tool' || m.role === 'user')) {
        for (const title of titles) expect(msg.content).not.toContain(title);
      }
    await page.evaluate((id) => {
      location.hash = '/ask/' + id;
    }, full.sent.chatId);
    const saved = await page.evaluate((id) => window.brief.getChat(id), full.sent.chatId);
    expect(JSON.stringify(saved?.toolCalls)).toContain(titles[1]!);
  } finally {
    await lab.cleanup();
  }
});
