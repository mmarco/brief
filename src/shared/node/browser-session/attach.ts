/**
 * Attach to the one Brief-owned Chrome over its loopback DevTools endpoint (add-browser-session-sources D1).
 * Main starts Chrome. Main and the backfill worker attach with this module, and a page is named by its
 * DevTools target id, which the page lease carries between the two processes. `close` ends only this
 * attachment: Chrome keeps running for the other process.
 */
import type { Browser, BrowserContext, Page, Response } from 'playwright-core';

/**
 * The page and response types, for code outside the two browser-session folders, which may not import
 * playwright-core (D16).
 */
export type { Page, Response };

export interface AttachedBrowser {
  pageByTarget(targetId: string): Promise<Page>;
  newPage(): Promise<{ page: Page; targetId: string }>;
  pages(): Promise<Array<{ page: Page; targetId: string }>>;
  /** Ends this attachment only. Chrome keeps running. */
  close(): Promise<void>;
  /** Asks Chrome to quit cleanly, so it writes its cookies and session to the profile. Only main calls it. */
  quitBrowser(): Promise<void>;
}

/**
 * The browser endpoint from the `DevToolsActivePort` file that Chrome writes into its profile: the port on
 * the first line, the browser path on the second. Null while the file is incomplete or malformed.
 */
export function devToolsEndpointFromPortFile(contents: string): string | null {
  const [portLine, pathLine] = contents.split(/\r?\n/);
  const port = Number(portLine);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return null;
  if (!pathLine || !/^\/devtools\/browser\/[\w-]+$/.test(pathLine)) return null;
  return `ws://127.0.0.1:${port}${pathLine}`;
}

const ATTACH_TIMEOUT_MS = 15_000;

/** The default context of the attached profile: the one that holds its cookies and pages. */
function profileContext(browser: Browser): BrowserContext {
  const context = browser.contexts()[0];
  if (!context) throw new Error('the browser has no profile context');
  return context;
}

export async function attachBrowser(endpoint: string): Promise<AttachedBrowser> {
  // Loaded on first use, so a process that never attaches (main at boot) does not load playwright-core.
  const { chromium } = await import('playwright-core');
  const browser = await chromium.connectOverCDP(endpoint, { timeout: ATTACH_TIMEOUT_MS });
  const targetIds = new WeakMap<Page, string>();

  const targetIdOf = async (page: Page): Promise<string> => {
    const known = targetIds.get(page);
    if (known) return known;
    const session = await page.context().newCDPSession(page);
    try {
      const { targetInfo } = await session.send('Target.getTargetInfo');
      targetIds.set(page, targetInfo.targetId);
      return targetInfo.targetId;
    } finally {
      await session.detach().catch(() => undefined);
    }
  };

  const pages = async (): Promise<Array<{ page: Page; targetId: string }>> => {
    const open = browser.contexts().flatMap((context) => context.pages());
    const results = await Promise.all(
      open.map(async (page) => {
        try {
          return { page, targetId: await targetIdOf(page) };
        } catch (error) {
          // A yielding account may close its own page while another account resolves a lease.
          if (!page.isClosed()) throw error;
          return null;
        }
      }),
    );
    return results.filter((entry) => entry !== null);
  };

  return {
    async pageByTarget(targetId) {
      const found = (await pages()).find((entry) => entry.targetId === targetId);
      if (!found) throw new Error(`the browser has no page with target ${targetId}`);
      return found.page;
    },
    async newPage() {
      const page = await profileContext(browser).newPage();
      return { page, targetId: await targetIdOf(page) };
    },
    pages,
    async quitBrowser() {
      const session = await browser.newBrowserCDPSession();
      // Chrome closes the connection while it answers, so the reply can be lost.
      await session.send('Browser.close').catch(() => undefined);
    },
    async close() {
      // For a browser reached over connectOverCDP, close() ends this connection only. Chrome keeps running.
      await browser.close();
    },
  };
}
