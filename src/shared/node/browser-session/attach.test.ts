import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachBrowser, devToolsEndpointFromPortFile, type AttachedBrowser } from './attach';
import { startTestChromium, type TestChromium } from './testing/chromium';

describe('devToolsEndpointFromPortFile', () => {
  it('reads the loopback browser endpoint from the port file', () => {
    expect(devToolsEndpointFromPortFile('53211\n/devtools/browser/abc-123\n')).toBe(
      'ws://127.0.0.1:53211/devtools/browser/abc-123',
    );
  });

  it('returns null for an incomplete or malformed file', () => {
    expect(devToolsEndpointFromPortFile('')).toBeNull();
    expect(devToolsEndpointFromPortFile('53211\n')).toBeNull();
    expect(devToolsEndpointFromPortFile('port\n/devtools/browser/x\n')).toBeNull();
    expect(devToolsEndpointFromPortFile('53211\n/elsewhere\n')).toBeNull();
  });
});

describe('attachBrowser', () => {
  let profile: string;
  let chrome: TestChromium;
  let attached: AttachedBrowser | undefined;

  beforeAll(async () => {
    profile = mkdtempSync(join(tmpdir(), 'brief-attach-'));
    chrome = await startTestChromium({ profileDir: profile });
  }, 60_000);

  afterAll(async () => {
    await attached?.close();
    await chrome?.stop();
    rmSync(profile, { recursive: true, force: true });
  });

  it('opens a page and finds it again by its target id', async () => {
    attached = await attachBrowser(chrome.endpoint);
    const { page, targetId } = await attached.newPage();
    expect(targetId).toMatch(/^[0-9A-F]{32}$/i);
    const marked = join(profile, 'marked.html');
    writeFileSync(marked, '<title>marked</title><p>page of the lease</p>');
    await page.goto(`file://${marked}`);

    const again = await attached.pageByTarget(targetId);
    expect(again).toBe(page);
    expect(await again.title()).toBe('marked');

    const listed = await attached.pages();
    expect(listed.find((entry) => entry.targetId === targetId)?.page).toBe(page);
  }, 30_000);

  it('finds a page that a second attachment opened', async () => {
    const other = await attachBrowser(chrome.endpoint);
    const { targetId } = await other.newPage();
    attached ??= await attachBrowser(chrome.endpoint);
    const found = await attached.pageByTarget(targetId);
    expect(found.url()).toBe('about:blank');
    await other.close();
  }, 30_000);

  it('rejects an unknown target id', async () => {
    attached ??= await attachBrowser(chrome.endpoint);
    await expect(attached.pageByTarget('0'.repeat(32))).rejects.toThrow(/no page/);
  });

  it('close disconnects and leaves Chrome running', async () => {
    const extra = await attachBrowser(chrome.endpoint);
    await extra.close();
    const again = await attachBrowser(chrome.endpoint);
    expect((await again.pages()).length).toBeGreaterThan(0);
    await again.close();
  }, 30_000);
});
