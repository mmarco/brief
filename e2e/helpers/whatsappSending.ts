import { expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { conversationHref } from '../../src/shared/web/chat';
import { FIXTURE_NEW_RECIPIENT } from '../../src/connectors/whatsapp/fixture-core.mjs';
import { openSettings } from './settings';
import { launchServices } from './launchServices';

export const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
export const ACCOUNT_KEY = 'whatsapp:+14155552699';
export const ANA = '14155551234@s.whatsapp.net';

export function count(profile: string, sql: string, ...args: unknown[]): number {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (db.prepare(sql).get(...args) as { n: number }).n;
  } finally {
    db.close();
  }
}

export function accountId(profile: string): string | null {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (
      (db.prepare('SELECT id FROM source_accounts WHERE account_key=?').get(ACCOUNT_KEY) as { id: string } | undefined)
        ?.id ?? null
    );
  } finally {
    db.close();
  }
}

export function counters(profile: string): { briefSends: number; briefUploads: number; briefCreates: number } {
  const root = join(profile, 'whatsapp', 'stores');
  const stores = existsSync(root) ? readdirSync(root) : [];
  const totals = { briefSends: 0, briefUploads: 0, briefCreates: 0 };
  for (const store of stores) {
    const file = join(root, store, '.fixture-state.json');
    if (!existsSync(file)) continue;
    const state = JSON.parse(readFileSync(file, 'utf8')) as Partial<typeof totals>;
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += state[key] ?? 0;
  }
  return totals;
}

export function nativeOperation(profile: string, operationId: string): { request_digest: string; envelope: string } {
  const root = join(profile, 'whatsapp', 'stores');
  const stores = readdirSync(root).filter((store) => existsSync(join(root, store, 'wacli.db')));
  expect(stores).toHaveLength(1);
  const db = new Database(join(root, stores[0]!, 'wacli.db'), { readonly: true });
  try {
    const row = db
      .prepare('SELECT request_digest,envelope FROM brief_operations WHERE operation_id=?')
      .get(operationId) as { request_digest: string; envelope: string } | undefined;
    expect(row).toBeDefined();
    return row!;
  } finally {
    db.close();
  }
}

export async function link(page: Page): Promise<void> {
  await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
  await page.getByTestId('add-whatsapp-account').click();
  await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('whatsapp-pair-close').click();
}

export async function openConversation(page: Page, account: string, nativeConversationId: string): Promise<void> {
  await page.evaluate(
    (href) => {
      location.hash = href;
    },
    conversationHref({ source: 'whatsapp', accountId: account, nativeConversationId }),
  );
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
}

export const FAMILY = '120363000000000001@g.us';
/** The fixture's verified new recipient, held in no chat: the stub's own constant, so the two cannot drift. */
export const NEW_RECIPIENT = FIXTURE_NEW_RECIPIENT;
export const NEW = `${NEW_RECIPIENT}@s.whatsapp.net`;

export function launchEnv(profile: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    BRIEF_WHATSAPP_FIXTURE: '1',
    WACLI_STUB_NOW: ANCHOR,
    WACLI_STUB_QR_MS: '100',
    BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    ...extra,
  };
}

/** The one linked helper store (the fixture's gate files and counters live in it). */
export function storeDir(profile: string): string {
  const root = join(profile, 'whatsapp', 'stores');
  const stores = readdirSync(root).filter((store) => existsSync(join(root, store, 'wacli.db')));
  expect(stores).toHaveLength(1);
  return join(root, stores[0]!);
}

export function fixtureState(profile: string): { briefChecks: number; syncs: number; linked: boolean } {
  const state = JSON.parse(readFileSync(join(storeDir(profile), '.fixture-state.json'), 'utf8')) as {
    briefChecks?: number;
    syncs?: number;
    linked?: boolean;
  };
  return { briefChecks: state.briefChecks ?? 0, syncs: state.syncs ?? 0, linked: state.linked ?? false };
}

export async function launchPage(app: Awaited<ReturnType<typeof launchServices>>): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return page;
}

export async function prepareGroup(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/chat/new';
  });
  await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
  const recipients = page.getByRole('combobox', { name: 'Add recipients' });
  await recipients.fill('Ana');
  await page.getByRole('option', { name: /Ana/ }).first().click();
  await recipients.fill('Ben');
  await page.getByRole('option', { name: /Ben/ }).first().click();
  await page.getByRole('checkbox', { name: 'Create a WhatsApp group' }).check();
  await page.getByLabel('Group name').fill(name);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('region', { name: 'WhatsApp group preparation' })).toBeVisible();
}
