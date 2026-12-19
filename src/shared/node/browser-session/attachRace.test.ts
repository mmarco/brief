import { it, expect, vi } from 'vitest';
import { attachBrowser } from './attach';
const pages = vi.hoisted(() => ({ closed: true }));
vi.mock('playwright-core', () => ({
  chromium: {
    connectOverCDP: async () => ({
      contexts: () => [
        {
          pages: () => [
            {
              isClosed: () => pages.closed,
              context: () => ({
                newCDPSession: async () => {
                  throw Error('target closed');
                },
              }),
            },
            {
              isClosed: () => false,
              context: () => ({
                newCDPSession: async () => ({
                  send: async () => ({ targetInfo: { targetId: 'live' } }),
                  detach: async () => {},
                }),
              }),
            },
          ],
        },
      ],
    }),
  },
}));
it('ignores a sibling page closed during lookup but reports a live attachment failure', async () => {
  const browser = await attachBrowser('fake');
  expect(await browser.pageByTarget('live')).toBeTruthy();
  pages.closed = false;
  await expect(browser.pages()).rejects.toThrow('target closed');
});
