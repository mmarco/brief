import type { Page } from 'playwright-core';
import type { SiteDataBrowser } from '../siteData';

/** An empty Chrome site inventory and successful site-data commands. */
export const siteDataBrowser: SiteDataBrowser = {
  pages: async () => [],
  newPage: async () => ({
    page: {
      close: async () => undefined,
      goto: async () => undefined,
      evaluateHandle: async () => ({ evaluate: async () => [] }),
      context: () => ({
        newCDPSession: async () => ({ send: async () => undefined, detach: async () => undefined }),
      }),
    } as unknown as Page,
  }),
};
