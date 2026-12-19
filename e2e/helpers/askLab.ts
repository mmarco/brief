/**
 * An owned Ask lab for e2e (complete-uat-ws06-ask-sessions D7/D9): a temporary profile, a temporary copy of the
 * checked-in Obsidian fixture vault (the fixture whose evidence a test can change), Brief launched directly with the
 * keys the test names (empty by default, so nothing can reach a cloud provider), and the scripted loopback model as the
 * user's Ollama (BRIEF_OLLAMA_ORIGIN; select it with `selectBackend('ollama')`). Only questions and settled rows are
 * read back; nothing leaves the Mac.
 */
import { expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './settings';
import { ScriptedModel } from './scriptedModel';
import type { AskBackendId } from '../../src/shared/web/askBackends';

const SEED = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');
/** A word only the lab note holds, so a question can find it without naming its text. */
export const LAB_KEYWORD = 'wombatledger';
export const LAB_NOTE = 'Projects/Lifecycle note.md';
export const labNote = (phrase: string): string => `# Lifecycle note\n\nThe ${LAB_KEYWORD} plan: ${phrase} at nine.\n`;

export interface AskLab {
  dir: string;
  vault: string;
  model: ScriptedModel;
  page: Page;
  /** Bounded main-process diagnostics from this launch only; no prior launch's fallback can qualify it. */
  launchLog: readonly string[];
  launch: (env?: Record<string, string>) => Promise<Page>;
  /** The running app of the last launch (a spec drives the browser fixtures in main through it). */
  app: () => ElectronApplication;
  close: () => Promise<void>;
  cleanup: () => Promise<void>;
  /** Connect the vault copy and wait until its records are held. */
  connect: () => Promise<void>;
  /** Run one complete vault walk now. */
  nextCheck: () => Promise<void>;
  idOf: (path: string) => string | null;
  count: (sql: string, ...args: unknown[]) => number;
  rows: <T>(sql: string, ...args: unknown[]) => T[];
  selectBackend: (backend: AskBackendId) => Promise<void>;
  /** The settled status of an answer row. */
  settled: (assistantMessageId: string) => Promise<string>;
}

export async function createAskLab(opts: { phrase?: string } = {}): Promise<AskLab> {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'brief-e2e-asklab-')));
  const vault = join(dir, 'Fixture Vault');
  cpSync(SEED, vault, { recursive: true });
  writeFileSync(join(vault, LAB_NOTE), labNote(opts.phrase ?? 'meet the ferry crew at Quarrypier'));
  const dbPath = join(dir, 'profile', 'brief.db');
  const model = new ScriptedModel();
  await model.start();
  let app: ElectronApplication | undefined;
  const launchLog: string[] = [];
  const lab = {
    dir,
    vault,
    model,
    page: undefined as unknown as Page,
    launchLog,
    launch: async (env: Record<string, string> = {}): Promise<Page> => {
      launchLog.length = 0;
      app = await electron.launch({
        args: ['.', `--user-data-dir=${join(dir, 'profile')}`],
        timeout: 30_000,
        env: {
          ...process.env,
          ANTHROPIC_API_KEY: '',
          LLMAPI_API_KEY: '',
          BRIEF_OBSIDIAN_FIXTURE: vault,
          BRIEF_OLLAMA_ORIGIN: model.url,
          ...env,
        },
      });
      const collect = (chunk: Buffer): void => {
        launchLog.push(...chunk.toString('utf8').split('\n'));
        if (launchLog.length > 2000) launchLog.splice(0, launchLog.length - 2000);
      };
      app.process().stdout?.on('data', collect);
      app.process().stderr?.on('data', collect);
      lab.page = await app.firstWindow();
      await lab.page.waitForFunction(() => !!window.brief);
      return lab.page;
    },
    app: (): ElectronApplication => {
      if (!app) throw new Error('Ask lab app is not running');
      return app;
    },
    close: async (): Promise<void> => {
      await app?.close();
      app = undefined;
    },
    cleanup: async (): Promise<void> => {
      await app?.close();
      app = undefined;
      await model.stop();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
    connect: async (): Promise<void> => {
      await openSettings(lab.page, 'obsidian');
      await lab.page.getByTestId('add-obsidian-vault').click();
      await expect.poll(async () => (await summary())?.count ?? 0, { timeout: 60_000 }).toBeGreaterThan(0);
    },
    nextCheck: async (): Promise<void> => {
      const before = (await summary())?.lastSuccess ?? 0;
      await lab.page.evaluate(() => window.brief.connectConnector('obsidian'));
      await expect.poll(async () => (await summary())?.lastSuccess ?? 0, { timeout: 30_000 }).toBeGreaterThan(before);
    },
    idOf: (path: string): string | null =>
      lab.rows<{ id: string }>('SELECT record_id id FROM obsidian_notes WHERE path=?', path)[0]?.id ?? null,
    count: (sql: string, ...args: unknown[]): number => lab.rows<{ n: number }>(sql, ...args)[0]?.n ?? 0,
    rows: <T>(sql: string, ...args: unknown[]): T[] => {
      const db = new Database(dbPath, { readonly: true });
      try {
        return db.prepare(sql).all(...args) as T[];
      } finally {
        db.close();
      }
    },
    selectBackend: async (backend: AskBackendId): Promise<void> => {
      await lab.page.evaluate((b) => window.brief.setLlmSettings({ ask: { backend: b } }), backend);
    },
    settled: async (assistantMessageId: string): Promise<string> => {
      let status = 'streaming';
      await expect
        .poll(
          () => {
            status =
              lab.rows<{ status: string }>('SELECT status FROM chat_messages WHERE id=?', assistantMessageId)[0]
                ?.status ?? 'missing';
            return status;
          },
          { timeout: 30_000 },
        )
        .not.toBe('streaming');
      return status;
    },
  };
  const summary = () =>
    lab.page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'obsidian'));
  return lab;
}
