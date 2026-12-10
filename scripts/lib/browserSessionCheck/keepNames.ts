/**
 * The `__name` helper for in-page functions of the real-account check runner (add-browser-session-sources task 12.3).
 *
 * `npx tsx` compiles with esbuild's `keepNames`, so every function body that the runner passes to `page.evaluate` or
 * `page.waitForFunction` holds calls of `__name(fn, "name")`. The page has no `__name`, and each such call throws
 * `ReferenceError: __name is not defined` in the page. The built app and Vitest do not compile that way.
 *
 * The runner attaches through `withKeepNamesHelper`: each page that the attachment hands out gets a `__name` that
 * returns its first argument, on its current document and, through a context init script, on each later document.
 * The helper changes no page content and reads nothing.
 */
import type { BrowserContext, Page } from 'playwright-core';
import type { AttachedBrowser } from '../../../src/shared/node/browser-session/attach';

/** The script that defines `__name` in a document. It leaves a `__name` of the site unchanged. */
export const KEEP_NAMES_SCRIPT =
  'if (typeof globalThis.__name !== "function") globalThis.__name = function (target) { return target; };';

type Attach = (endpoint: string) => Promise<AttachedBrowser>;

/** `attach`, with the `__name` helper in every page that the attachment hands out. */
export function withKeepNamesHelper(attach: Attach): Attach {
  return async (endpoint) => {
    const browser = await attach(endpoint);
    const contexts = new WeakSet<BrowserContext>();
    const pages = new WeakSet<Page>();
    const prepare = async (page: Page): Promise<Page> => {
      const context = page.context();
      if (!contexts.has(context)) {
        contexts.add(context);
        await context.addInitScript(KEEP_NAMES_SCRIPT);
      }
      if (!pages.has(page)) {
        pages.add(page);
        // The current document: the init script runs on later documents only. A page that navigates now gets it there.
        await page.evaluate(KEEP_NAMES_SCRIPT).catch(() => undefined);
      }
      return page;
    };
    return {
      ...browser,
      pageByTarget: async (targetId) => prepare(await browser.pageByTarget(targetId)),
      async newPage() {
        const made = await browser.newPage();
        return { page: await prepare(made.page), targetId: made.targetId };
      },
      async pages() {
        const open = await browser.pages();
        return Promise.all(open.map(async (entry) => ({ page: await prepare(entry.page), targetId: entry.targetId })));
      },
    };
  };
}
