/**
 * Gmail's own compose form in the account's page (add-browser-session-sources D6), as the real web app showed it on
 * 2026-12-06. Brief types into the form and uses its controls. The web app itself makes every request that changes
 * Gmail: the draft saves, the send and the discard. Brief makes no state-changing request of its own.
 *
 * Facts of the real form (2026-12-06, hidden Chrome):
 * - `#inbox?compose=new` opens a new form in a `[role=dialog]`. A hidden `input[name=draft]` holds the draft's sync
 *   id (`#msg-a:r<decimal>`) from the start. It stays the same through every save. The message's hex id changes with
 *   each save.
 * - A typed address in `input[aria-label="To recipients"]` becomes a committed chip (`[data-hovercard-id]`) when the
 *   field loses focus. A comma does not commit it.
 * - `[aria-label^="Save & close"]` saves and closes the form. `[data-tooltip^="Discard draft"]` deletes the draft.
 *   Both act on a dispatched mouse sequence.
 * - A link with a draft or message id (`#drafts?compose=<id>`) does not open a saved draft. A Message-ID search
 *   (`#search/rfc822msgid:<id>`) lists the draft's thread (`tr.zA` with `[data-thread-id="#thread-…"]`), and a click
 *   on that row opens the saved draft in its form.
 * - Each save answer (`/sync/u/<n>/i/s`) holds the saved message: its sync id at `[0]`, its labels at `[10]` and its
 *   hex id at `[55]`, in a thread with its sync id at `[3]` and its messages at `[4]`.
 *
 * Each form that Brief uses gets a `data-brief-form` mark, so every later step acts on that form only.
 */
import { randomBytes } from 'node:crypto';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';

/** The selectors of the real compose form (2026-12-06). A form without them is a changed page (D7). */
export const GMAIL_COMPOSE = Object.freeze({
  draft: 'input[name="draft"]',
  subject: 'input[name="subjectbox"]',
  body: 'div[aria-label="Message Body"][role="textbox"]',
  input: {
    to: 'input[aria-label="To recipients"]',
    cc: 'input[aria-label="Cc recipients"]',
    bcc: 'input[aria-label="Bcc recipients"]',
  },
  show: {
    cc: '[role="link"][aria-label^="Add Cc recipients"]',
    bcc: '[role="link"][aria-label^="Add Bcc recipients"]',
  },
  file: 'input[type="file"][name="Filedata"]',
  removeFile: '[role="button"][aria-label^="Remove attachment"]',
  send: '[role="button"][data-tooltip^="Send"]',
  discard: '[role="button"][data-tooltip^="Discard draft"]',
  saveClose: '[aria-label^="Save & close"]',
  row: 'tr.zA',
  message: '[data-legacy-message-id]',
  reply: '[aria-label="Reply"]',
  forward: '[aria-label="Forward"]',
});

export type RecipientField = 'to' | 'cc' | 'bcc';

/** What a form shows now: committed chips, typed text that is not committed, and the Send control. */
export interface GmailFormState {
  to: string[];
  cc: string[];
  bcc: string[];
  typed: string[];
  /** The typed text of each field. */
  typedIn: Record<RecipientField, string[]>;
  /** Null when the form has no Send control. */
  sendEnabled: boolean | null;
}

/** A form that Brief marked, and the draft it edits. */
export interface GmailForm {
  token: string;
  /** The draft's sync id, `msg-a:r<decimal>`. */
  draftSync: string;
}

const POLL_MS = 150;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `source`, a function in page JavaScript, with 1 JSON argument. No function crosses as a Node function. */
const inPage = <T>(page: Page, source: string, arg: unknown): Promise<T> =>
  page.evaluate(`(${source})(${JSON.stringify(arg)})`) as Promise<T>;

/** Page JavaScript: the form that a mark names, or null. */
const FORM_OF = `(token) => document.querySelector('[data-brief-form="' + token + '"]')`;

/** Page JavaScript: a dispatched mouse sequence on 1 element. Gmail's controls act on it. */
const PRESS = `(el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); }`;

/**
 * Page JavaScript: the start of a script that presses a control, for the call token `once`. `until` runs a script
 * again when its answer is lost (a navigation can lose it after the press). The script records its answer under the
 * token before it presses, and a second run with the same token gives that answer and presses nothing (review 14.1,
 * finding 8).
 */
const ONCE = `const done = (window.__briefPressed = window.__briefPressed || {});
  if (Object.prototype.hasOwnProperty.call(done, once)) return done[once];`;

/** A new call token for 1 press. */
const pressToken = (): string => randomBytes(8).toString('hex');

/** Polls `read` until it gives a value that is not null, or throws `BrowserNeedsUpdateError(where)` at the deadline. */
async function until<T>(
  read: () => Promise<T | null>,
  timeoutMs: number,
  where: string,
  signal: AbortSignal,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal.throwIfAborted();
    const value = await read().catch(() => null);
    if (value !== null) return value;
    if (Date.now() >= deadline) throw new BrowserNeedsUpdateError(where);
    await sleep(POLL_MS);
  }
}

/** Marks the form that holds `draftSync` and gives its mark, or null when no form holds it. */
async function markForm(page: Page, draftSync: string): Promise<string | null> {
  const token = randomBytes(6).toString('hex');
  const marked = await inPage<boolean>(
    page,
    `({ draft, sel, token }) => {
      const input = [...document.querySelectorAll(sel)].find((i) => i.value === '#' + draft || i.value === draft);
      const box = input && (input.closest('[role="dialog"]') || input.closest('[role="region"]') || input.closest('form') && input.closest('form').parentElement);
      if (!box) return false;
      box.setAttribute('data-brief-form', token);
      return true;
    }`,
    { draft: draftSync, sel: GMAIL_COMPOSE.draft, token },
  );
  return marked ? token : null;
}

/** The sync id of every draft input in the page now. */
const draftInputs = (page: Page): Promise<string[]> =>
  inPage<string[]>(page, `(sel) => [...document.querySelectorAll(sel)].map((i) => i.value)`, GMAIL_COMPOSE.draft);

const syncOf = (value: string): string | null => {
  const id = value.replace(/^#/, '');
  return /^msg-a:r-?\d{1,24}$/.test(id) ? id : null;
};

/** Opens a new compose form (`#inbox?compose=new`) and marks it. */
export async function openNewForm(page: Page, timeoutMs: number, signal: AbortSignal): Promise<GmailForm> {
  const before = new Set(await draftInputs(page));
  // From the inbox, so the address changes and the web app opens a new form even after an earlier one.
  await page.evaluate(`location.hash = "#inbox"`);
  await page.evaluate(`location.hash = "#inbox?compose=new"`);
  const draftSync = await until(
    async () => (await draftInputs(page)).map((v) => (before.has(v) ? null : syncOf(v))).find((v) => v) ?? null,
    timeoutMs,
    'gmail.compose',
    signal,
  );
  const token = await markForm(page, draftSync);
  if (!token) throw new BrowserNeedsUpdateError('gmail.compose');
  return { token, draftSync };
}

/**
 * Shows the list of a search. When the page shows that list already (after a form that it opened closed), the address
 * stays: the web app keeps the list. A quick change to the inbox and back lost the list on the real app (2026-12-06).
 */
async function showSearch(page: Page, q: string): Promise<void> {
  const hash = `#search/${encodeURIComponent(q)}`;
  await page.evaluate(`if (location.hash !== ${JSON.stringify(hash)}) location.hash = ${JSON.stringify(hash)}`);
}

/** Lists the thread of a Message-ID search and clicks its row. False when the row did not show in time. */
async function openSearchRow(
  page: Page,
  messageIdHeader: string,
  threadSync: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  const q = `rfc822msgid:${messageIdHeader.replace(/^<|>$/g, '')}`;
  await showSearch(page, q);
  const once = pressToken();
  await until(
    () =>
      inPage<true | null>(
        page,
        `({ row, thread, once }) => {
          ${ONCE}
          // Gmail keeps earlier list views in the page, hidden: only a shown row counts.
          const tr = [...document.querySelectorAll(row)].find((r) => {
            const s = r.querySelector('[data-thread-id]');
            return r.offsetParent !== null && s && s.getAttribute('data-thread-id') === '#' + thread;
          });
          if (!tr) return null;
          done[once] = true;
          tr.click();
          return true;
        }`,
        { row: GMAIL_COMPOSE.row, thread: threadSync, once },
      ),
    timeoutMs,
    'gmail.search-row',
    signal,
  );
}

/** Opens the thread view of 1 thread through a Message-ID search and a click on its row. */
export const openThreadView = (
  page: Page,
  thread: { messageIdHeader: string; threadSync: string },
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> => openSearchRow(page, thread.messageIdHeader, thread.threadSync, timeoutMs, signal);

/**
 * Presses the star control of 1 thread's row in a Message-ID search list, without opening the thread: `Not starred`
 * adds the star to the thread's last message, `Starred` removes the thread's stars. Polls until the control shows.
 */
export async function pressRowStar(
  page: Page,
  thread: { messageIdHeader: string; threadSync: string },
  starred: boolean,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  const q = `rfc822msgid:${thread.messageIdHeader.replace(/^<|>$/g, '')}`;
  await showSearch(page, q);
  const once = pressToken();
  await until(
    () =>
      inPage<true | null>(
        page,
        `({ row, thread, label, once }) => {
          ${ONCE}
          const tr = [...document.querySelectorAll(row)].find((r) => {
            const s = r.querySelector('[data-thread-id]');
            return r.offsetParent !== null && s && s.getAttribute('data-thread-id') === '#' + thread;
          });
          const star = tr && tr.querySelector('[aria-label="' + label + '"]');
          if (!star) return null;
          done[once] = true;
          (${PRESS})(star);
          return true;
        }`,
        { row: GMAIL_COMPOSE.row, thread: thread.threadSync, label: starred ? 'Not starred' : 'Starred', once },
      ),
    timeoutMs,
    'gmail.row-star',
    signal,
  );
}

/**
 * Presses the star control of 1 message in the open thread view: `Not starred` to add the star, `Starred` to remove
 * it. A collapsed message is opened first. Polls until the control shows, or throws `BrowserNeedsUpdateError`.
 */
export async function pressMessageStar(
  page: Page,
  hex: string,
  starred: boolean,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  const once = pressToken();
  await until(
    () =>
      inPage<true | null>(
        page,
        `({ sel, hex, label, once }) => {
          ${ONCE}
          const press = ${PRESS};
          const boxes = [...document.querySelectorAll(sel)];
          const box = boxes.find((m) => m.getAttribute('data-legacy-message-id') === hex);
          if (!box) return null;
          const main = document.querySelector('[role="main"]');
          const own = '[role="checkbox"][aria-label="' + label + '"]';
          // The star is in the message's own header, or in the thread's header when the thread has this message only.
          const star = box.querySelector(own) || (boxes.length === 1 && main ? main.querySelector(own) : null);
          if (!star) { if (!box.hasAttribute('data-brief-opened')) { box.setAttribute('data-brief-opened', '1'); press(box); } return null; }
          done[once] = true;
          press(star);
          return true;
        }`,
        { sel: GMAIL_COMPOSE.message, hex, label: starred ? 'Not starred' : 'Starred', once },
      ),
    timeoutMs,
    'gmail.star',
    signal,
  );
}

/**
 * Opens a saved draft in its form: a Message-ID search lists its thread, and a click on the row opens the draft (a
 * new message in a dialog, a reply inline in its thread). Marks the form.
 */
export async function openDraftForm(
  page: Page,
  draft: { draftSync: string; threadSync: string; messageIdHeader: string },
  timeoutMs: number,
  signal: AbortSignal,
): Promise<GmailForm> {
  await openSearchRow(page, draft.messageIdHeader, draft.threadSync, timeoutMs, signal);
  const token = await until(() => markForm(page, draft.draftSync), timeoutMs, 'gmail.compose', signal);
  return { token, draftSync: draft.draftSync };
}

/**
 * Opens a reply or forward form of 1 message in its thread view: a Message-ID search lists the thread, a click opens
 * it, and the message's own Reply or Forward control opens the form. Marks the new form.
 */
export async function openAnswerForm(
  page: Page,
  message: { hex: string; threadSync: string; messageIdHeader: string },
  kind: 'reply' | 'forward',
  timeoutMs: number,
  signal: AbortSignal,
): Promise<GmailForm> {
  await openSearchRow(page, message.messageIdHeader, message.threadSync, timeoutMs, signal);
  // The drafts that the thread view shows itself (a saved reply shows inline) are not the new form: the forms in the
  // page just before the press are left out.
  const once = pressToken();
  const pressed = await until(
    () =>
      inPage<string[] | null>(
        page,
        `({ sel, hex, control, draft, once }) => {
          ${ONCE}
          const press = ${PRESS};
          const boxes = [...document.querySelectorAll(sel)];
          const box = boxes.find((m) => m.getAttribute('data-legacy-message-id') === hex);
          if (!box) return null;
          const main = document.querySelector('[role="main"]');
          // The control is in the message's own header, or below the thread when the thread has this message only.
          const button = box.querySelector(control) || (boxes.length === 1 && main ? main.querySelector(control) : null);
          if (!button) { if (!box.hasAttribute('data-brief-opened')) { box.setAttribute('data-brief-opened', '1'); press(box); } return null; }
          const before = [...document.querySelectorAll(draft)].map((i) => i.value);
          done[once] = before;
          press(button);
          return before;
        }`,
        {
          sel: GMAIL_COMPOSE.message,
          hex: message.hex,
          control: GMAIL_COMPOSE[kind],
          draft: GMAIL_COMPOSE.draft,
          once,
        },
      ),
    timeoutMs,
    'gmail.answer',
    signal,
  );
  const before = new Set(pressed);
  const draftSync = await until(
    async () => (await draftInputs(page)).map((v) => (before.has(v) ? null : syncOf(v))).find((v) => v) ?? null,
    timeoutMs,
    'gmail.compose',
    signal,
  );
  const token = await markForm(page, draftSync);
  if (!token) throw new BrowserNeedsUpdateError('gmail.compose');
  return { token, draftSync };
}

/** What the marked form shows now. Throws `BrowserNeedsUpdateError` when the form or its To field is gone. */
export async function readFormState(page: Page, form: GmailForm): Promise<GmailFormState> {
  const state = await inPage<GmailFormState | null>(
    page,
    `({ token, send }) => {
      const box = (${FORM_OF})(token);
      if (!box) return null;
      const field = (name) => {
        const f = box.querySelector('[name="' + name + '"]');
        if (!f) return { chips: [], typed: [] };
        return {
          chips: [...f.querySelectorAll('[data-hovercard-id]')].map((c) => c.getAttribute('data-hovercard-id') || ''),
          typed: [...f.querySelectorAll('input')].map((i) => i.value || ''),
        };
      };
      if (!box.querySelector('[name="to"]')) return null;
      const to = field('to'), cc = field('cc'), bcc = field('bcc');
      const control = box.querySelector(send);
      return {
        to: to.chips, cc: cc.chips, bcc: bcc.chips,
        typed: [...to.typed, ...cc.typed, ...bcc.typed],
        typedIn: { to: to.typed, cc: cc.typed, bcc: bcc.typed },
        sendEnabled: control ? control.getAttribute('aria-disabled') !== 'true' : null,
      };
    }`,
    { token: form.token, send: GMAIL_COMPOSE.send },
  );
  if (!state) throw new BrowserNeedsUpdateError('gmail.compose');
  return state;
}

const normal = (a: string): string => a.trim().toLowerCase();
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].map(normal).sort().join('\n') === [...b].map(normal).sort().join('\n');

/**
 * Sets the recipients of 1 field: removes the committed chips when they differ, types the addresses, and commits them
 * by moving the focus to the subject (or the body of a reply card).
 */
async function setRecipients(page: Page, form: GmailForm, field: RecipientField, want: readonly string[]) {
  const current = await readFormState(page, form);
  const settled = (state: GmailFormState): boolean =>
    sameList(state[field], want) && state.typedIn[field].every((t) => t.trim() === '');
  if (settled(current)) return;
  if (field !== 'to')
    await inPage(
      page,
      `({ token, sel, input }) => { const box = (${FORM_OF})(token); const link = box && !box.querySelector(input) && box.querySelector(sel); if (link) (${PRESS})(link); }`,
      { token: form.token, sel: GMAIL_COMPOSE.show[field], input: GMAIL_COMPOSE.input[field] },
    );
  await click(page, form, GMAIL_COMPOSE.input[field], `gmail.compose-${field}`);
  // Backspace in an empty recipient input selects, then removes, the last chip.
  for (let i = 0; i < 3 * current[field].length + 3; i++) {
    if ((await readFormState(page, form))[field].length === 0) break;
    await page.keyboard.press('Backspace');
  }
  if (want.length > 0) await page.keyboard.type(want.join(', '), { delay: 10 });
  await blur(page, form);
  // The field can commit the typed addresses as chips after it loses the focus. In a hidden window the real form
  // kept them as typed text until the save (2026-12-06): the save took them, and the reopened form showed chips.
  const deadline = Date.now() + 2_000;
  while (!settled(await readFormState(page, form)) && Date.now() < deadline) await sleep(POLL_MS);
}

/** The addresses that a field shows: its chips and the addresses in its typed text. */
export function shownAddresses(state: GmailFormState, field: RecipientField): string[] {
  const typed = state.typedIn[field].flatMap((t) => t.split(/[,;\s]+/)).filter((t) => t !== '');
  return [...state[field], ...typed];
}

/**
 * Clicks 1 element of the marked form, as a person does. When another layer covers it (the address suggestions of a
 * recipient field did on a second account, 2026-12-06), the element gets the focus from a script instead. Throws
 * `BrowserNeedsUpdateError(where)` when the form has no such element or it cannot take the focus.
 */
async function click(page: Page, form: GmailForm, selector: string, where: string): Promise<void> {
  const target = page.locator(`[data-brief-form="${form.token}"] ${selector}`).first();
  for (let attempt = 1; attempt <= 2; attempt++) {
    if ((await target.count()) === 0) throw new BrowserNeedsUpdateError(where);
    const clicked = await target.click({ timeout: 3_000 }).then(
      () => true,
      () => false,
    );
    if (clicked) return;
  }
  const focused = await inPage<boolean>(
    page,
    `({ token, sel }) => { const box = (${FORM_OF})(token); const el = box && box.querySelector(sel); if (!el) return false; el.focus(); return document.activeElement === el; }`,
    { token: form.token, sel: selector },
  );
  if (!focused) throw new BrowserNeedsUpdateError(where);
}

/**
 * Moves the focus out of the recipient fields with a click on the subject (or on the body of a reply card). In a hidden
 * window the real form kept the typed addresses as typed text until its save (2026-12-06); the save took them.
 */
async function blur(page: Page, form: GmailForm) {
  const hasSubject = await inPage<boolean>(
    page,
    `({ token, sel }) => { const box = (${FORM_OF})(token); return !!(box && box.querySelector(sel)); }`,
    { token: form.token, sel: GMAIL_COMPOSE.subject },
  );
  if (hasSubject) await click(page, form, GMAIL_COMPOSE.subject, 'gmail.compose-subject');
  else await click(page, form, GMAIL_COMPOSE.body, 'gmail.compose-body');
}

/**
 * Replaces the body of the marked form as a person's paste does: the editor gets a paste event with the HTML and the
 * text, and Gmail's own paste handling writes them. Gmail's page enforces Trusted Types, so `insertHTML` is refused
 * (2026-12-06). When the editor does not take the paste, the text goes in through `insertText`.
 */
async function setBody(page: Page, form: GmailForm, body: { html?: string | undefined; text: string }) {
  const done = await inPage<boolean>(
    page,
    `async ({ token, sel, html, text }) => {
      const box = (${FORM_OF})(token);
      const el = box && box.querySelector(sel);
      if (!el) return false;
      const selectAll = () => {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      };
      const plain = (v) => v.replace(/\\s+/g, ' ').trim();
      // The words of a text, in order: a quotation or a list has marks in the text form ("> ", "- ") that the editor's
      // own text of the same HTML does not have.
      const words = (v) => (v.match(/[\\p{L}\\p{N}]+/gu) || []).join(' ');
      // The text of the pasted HTML without a parser (Gmail's Trusted Types refuse an HTML string to a parser).
      const textOf = (h) =>
        h
          .replace(/<(style|script)\\b[\\s\\S]*?<\\/\\1>/gi, ' ')
          .replace(/<[^>]*>/g, ' ')
          .replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
          .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
          .replace(/&[a-z]+;/gi, ' ');
      selectAll();
      if (html) {
        const data = new DataTransfer();
        data.setData('text/html', html);
        data.setData('text/plain', text);
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 300));
        const shown = el.innerText || '';
        if (plain(shown) === plain(text) || words(shown) === words(textOf(html))) return true;
        selectAll();
      }
      document.execCommand('insertText', false, text);
      return plain(el.innerText || '') === plain(text);
    }`,
    { token: form.token, sel: GMAIL_COMPOSE.body, html: body.html ?? null, text: body.text },
  );
  if (!done) throw new BrowserNeedsUpdateError('gmail.compose-body');
}

/** The fields that a save through the form writes. */
export interface GmailFormFields {
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  /** Null keeps the subject that the form shows (a reply card has no subject field). */
  subject: string | null;
  body: { html?: string | undefined; text: string };
  /** Undefined keeps the files; otherwise the form's files are replaced with these paths. */
  attachPaths?: readonly string[] | undefined;
}

/** Writes the fields into the marked form. The web app saves the draft itself. */
export async function fillForm(page: Page, form: GmailForm, fields: GmailFormFields): Promise<void> {
  for (const field of ['to', 'cc', 'bcc'] as const) await setRecipients(page, form, field, fields[field]);
  if (fields.subject !== null) {
    // A click focuses the subject, the select-all key selects its text, and the typed subject replaces it.
    await click(page, form, GMAIL_COMPOSE.subject, 'gmail.compose-subject');
    await page.keyboard.press('ControlOrMeta+A');
    if (fields.subject === '') await page.keyboard.press('Backspace');
    else await page.keyboard.type(fields.subject, { delay: 5 });
  }
  await setBody(page, form, fields.body);
  if (fields.attachPaths !== undefined) {
    // Remove the form's files, then add the chosen ones through the form's own file input.
    for (let i = 0; i < 50; i++) {
      const removed = await inPage<boolean>(
        page,
        `({ token, sel }) => { const box = (${FORM_OF})(token); const b = box && box.querySelector(sel); if (!b) return false; (${PRESS})(b); return true; }`,
        { token: form.token, sel: GMAIL_COMPOSE.removeFile },
      );
      if (!removed) break;
      await sleep(POLL_MS);
    }
    if (fields.attachPaths.length > 0) {
      const input = page.locator(`[data-brief-form="${form.token}"] ${GMAIL_COMPOSE.file}`).first();
      if ((await input.count()) === 0) throw new BrowserNeedsUpdateError('gmail.compose-file');
      await input.setInputFiles([...fields.attachPaths], { timeout: 10_000 }).catch(() => {
        throw new BrowserNeedsUpdateError('gmail.compose-file');
      });
    }
  }
}

/** Presses 1 control of the marked form. False when the form has no such control. */
export function pressControl(page: Page, form: GmailForm, control: 'send' | 'discard' | 'saveClose'): Promise<boolean> {
  return inPage<boolean>(
    page,
    `({ token, sel }) => { const box = (${FORM_OF})(token); const b = box && box.querySelector(sel); if (!b) return false; (${PRESS})(b); return true; }`,
    { token: form.token, sel: GMAIL_COMPOSE[control] },
  );
}

/** Closes the marked form, which makes the web app save the draft: Save & close, or leaving the thread of a reply. */
export async function closeForm(page: Page, form: GmailForm): Promise<void> {
  if (!(await pressControl(page, form, 'saveClose'))) await page.evaluate(`location.hash = "#inbox"`);
}

/** The saved message of a draft, as a save answer of the web app gives it. */
export interface GmailSavedDraft {
  hex: string;
  threadSync: string;
  labels: string[];
}

const HEX_ID = /^[0-9a-f]{1,16}$/;
const THREAD_SYNC = /^thread-[a-z]:r?-?\d{1,24}$/;

/** The saved message `draftSync` in 1 save answer of the web app, or null. A bounded walk of the answer's arrays. */
export function savedDraftIn(answer: unknown, draftSync: string): GmailSavedDraft | null {
  let budget = 200_000;
  const walk = (value: unknown, depth: number): GmailSavedDraft | null => {
    if (!Array.isArray(value) || depth > 20 || --budget < 0) return null;
    const messages = value[4];
    if (typeof value[3] === 'string' && THREAD_SYNC.test(value[3]) && Array.isArray(messages))
      for (const m of messages) {
        if (!Array.isArray(m) || m[0] !== draftSync) continue;
        const hex: unknown = m[55];
        const labels: unknown = m[10];
        if (typeof hex === 'string' && HEX_ID.test(hex) && Array.isArray(labels))
          return { hex, threadSync: value[3], labels: labels.filter((l): l is string => typeof l === 'string') };
      }
    for (const child of value) {
      const found = walk(child, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(answer, 0);
}

/**
 * Records the save answers of the web app for 1 draft while a form is open. `latest` gives the last saved state of
 * the draft. The answers are read in Node: they are the provider's answers, never a request header or body.
 */
export function watchDraftSaves(page: Page): {
  latest(draftSync: string): GmailSavedDraft | null;
  settled(): Promise<void>;
  stop(): void;
} {
  const answers: unknown[] = [];
  const pending = new Set<Promise<void>>();
  const onResponse = (response: { url(): string; text(): Promise<string> }): void => {
    if (!/\/sync\/u\/\d+\/i\/s(\?|$)/.test(response.url())) return;
    const read = response
      .text()
      .then((text) => {
        try {
          answers.push(JSON.parse(text.replace(/^\)\]\}'[^\n]*\n/, '')) as unknown);
        } catch {
          // Not JSON: no draft state.
        }
      })
      .catch(() => undefined)
      .finally(() => pending.delete(read));
    pending.add(read);
  };
  page.on('response', onResponse);
  return {
    latest(draftSync) {
      for (let i = answers.length - 1; i >= 0; i--) {
        const found = savedDraftIn(answers[i], draftSync);
        if (found) return found;
      }
      return null;
    },
    async settled() {
      await Promise.all([...pending]);
    },
    stop: () => void page.off('response', onResponse),
  };
}
