/**
 * A press of a Gmail control happens once (review 14.1, finding 8): the polling of `until` re-runs a page script when
 * its answer is lost, and a script that presses a control must not press it again then.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import { openAnswerForm, openThreadView, pressMessageStar, pressRowStar } from './composeForm';

let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let page: Page;

beforeAll(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gmail-compose-form-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  page = (await browser.newPage()).page;
  return async () => void (await page.close().catch(() => undefined));
});

const THREAD = 'thread-f:1';
const PAGE = `<!doctype html><body><table><tr class="zA"><td><span data-thread-id="#${THREAD}"></span>
  <span role="button" aria-label="Not starred" id="row-star"></span></td></tr></table>
  <div data-legacy-message-id="abc"><span role="checkbox" aria-label="Not starred" id="msg-star"></span>
  <span aria-label="Reply" id="reply"></span></div>
  <script>
    window.clicks = {};
    for (const el of document.querySelectorAll('tr, #row-star, #msg-star, #reply'))
      el.addEventListener('click', () => (window.clicks[el.id || el.tagName] = (window.clicks[el.id || el.tagName] || 0) + 1));
    document.getElementById('reply').addEventListener('click', () => {
      const input = document.createElement('input');
      input.name = 'draft';
      input.value = '#msg-a:r-1';
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.appendChild(input);
      document.body.appendChild(dialog);
    });
  </script></body>`;

/** The first answer of a page script that holds `marker` is lost after the script ran, as a navigation can do. */
function loseFirstAnswer(marker: string): void {
  const evaluate = page.evaluate.bind(page) as (script: string) => Promise<unknown>;
  let lost = false;
  (page as unknown as { evaluate: (script: string) => Promise<unknown> }).evaluate = async (script: string) => {
    const answer = await evaluate(script);
    if (!lost && typeof script === 'string' && script.includes(marker)) {
      lost = true;
      throw new Error('the answer of the page script was lost');
    }
    return answer;
  };
}

const clicks = (): Promise<Record<string, number>> => page.evaluate('window.clicks') as Promise<Record<string, number>>;
const signal = new AbortController().signal;
const thread = { messageIdHeader: '<m1@example.com>', threadSync: THREAD };

describe.skipIf(process.platform === 'win32')('Gmail compose form presses (review 14.1, finding 8)', () => {
  it('clicks a search row once when the answer of the click script is lost', async () => {
    await page.setContent(PAGE);
    loseFirstAnswer('data-thread-id');
    await openThreadView(page, thread, 3_000, signal);
    expect((await clicks()).TR).toBe(1);
  }, 30_000);

  it('presses the star of a row once when the answer of the press script is lost', async () => {
    await page.setContent(PAGE);
    loseFirstAnswer('data-thread-id');
    await pressRowStar(page, thread, true, 3_000, signal).catch(() => undefined);
    expect((await clicks())['row-star']).toBe(1);
  }, 30_000);

  it('presses the star of a message once when the answer of the press script is lost', async () => {
    await page.setContent(PAGE);
    loseFirstAnswer('data-legacy-message-id');
    await pressMessageStar(page, 'abc', true, 3_000, signal).catch(() => undefined);
    expect((await clicks())['msg-star']).toBe(1);
  }, 30_000);

  it('presses Reply once when the answer of the press script is lost', async () => {
    await page.setContent(PAGE);
    loseFirstAnswer('control');
    await openAnswerForm(page, { hex: 'abc', ...thread }, 'reply', 3_000, signal).catch(() => undefined);
    expect((await clicks()).reply).toBe(1);
  }, 30_000);
});
