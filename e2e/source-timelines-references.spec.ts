/**
 * Capture the six app states in unify-source-timelines-and-contact-threads/design.md.
 * Run only with BRIEF_REFERENCE_CAPTURE=1 and --project=references.
 * The PNG and geometry JSON files are test artifacts. The paired Subframe scoring is manual.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conversationHref } from '../src/shared/web/chat';
import { createTestProfile, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import { chooseDefaultSlackCorpus, sourceTimelinesCorpus } from './helpers/slackFixtureDefaultCorpus';
import { annaLopezChat, connectWhatsappFixtureWith, weekendPlansChat } from './helpers/whatsappFixtureChats';
import { ScriptedModel, text, toolCall } from './helpers/scriptedModel';

test.skip(
  process.env.BRIEF_REFERENCE_CAPTURE !== '1',
  'Opt-in capture: BRIEF_REFERENCE_CAPTURE=1 with --project=references',
);

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'compact', width: 1024, height: 720 },
  { name: 'narrow', width: 390, height: 700 },
] as const;

const route = (page: Page, href: string) =>
  page.evaluate((hash) => {
    location.hash = hash;
  }, href);

/** Get the visible region boxes and source controls in CSS pixels. */
function geometry(page: Page) {
  return page.evaluate(() => {
    const bounds = (element: Element | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    const box = (selector: string) => bounds(document.querySelector(selector));
    const visibleRow = (selector: string) =>
      [...document.querySelectorAll(selector)].find((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
      }) ?? null;
    const contactRow = visibleRow('[data-testid="contact-history"] [data-row-id]');
    const messageRow = visibleRow('[data-chat-record]');
    const selectedSlackRow = document
      .querySelector('[data-testid="contact-history"] .chat-message--current')
      ?.closest('[data-row-id]');
    const selectedSender = selectedSlackRow?.querySelector('.chat-message__content > header') ?? null;
    const selectedBody = selectedSlackRow?.querySelector('.chat-message__bubble') ?? null;
    const selectedTextLine = selectedBody?.querySelector('.markdown-viewer p, p') ?? null;
    const selectedReactions = selectedSlackRow?.querySelector('.message-reactions, .chat-reactions') ?? null;
    const selectedSummary = selectedSlackRow?.querySelector('.chat-message__thread-summary') ?? null;
    const verticalGap = (top: Element | null, bottom: Element | null) =>
      top && bottom ? Math.round(bottom.getBoundingClientRect().top - top.getBoundingClientRect().bottom) : null;
    const intersectsViewport = (element: Element | null) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
    };
    const contactScroller = document.querySelector('[data-testid="contact-history"] [data-virtuoso-scroller]');
    const contactScrollerBox = contactScroller?.getBoundingClientRect();
    const contactOverflow = contactScrollerBox
      ? [...contactScroller!.querySelectorAll('*')]
          .map((node) => {
            const rect = node.getBoundingClientRect();
            return {
              tag: node.tagName.toLowerCase(),
              className: node.getAttribute('class'),
              text: node.textContent?.trim().slice(0, 70) ?? '',
              rightOverhang: Math.round(rect.right - contactScrollerBox.right),
            };
          })
          .filter((node) => node.rightOverhang > 1)
          .sort((a, b) => b.rightOverhang - a.rightOverhang)
          .slice(0, 5)
      : [];
    const style = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const computed = getComputedStyle(element);
      return {
        fontFamily: computed.fontFamily,
        fontSize: computed.fontSize,
        lineHeight: computed.lineHeight,
        color: computed.color,
        background: computed.backgroundColor,
        border: computed.borderColor,
      };
    };
    return {
      hash: location.hash,
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      theme: document.documentElement.dataset.theme ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      innerContactOverflow: contactScroller && {
        clientWidth: contactScroller.clientWidth,
        scrollWidth: contactScroller.scrollWidth,
        overhang: contactScroller.scrollWidth - contactScroller.clientWidth,
        offenders: contactOverflow,
      },
      regions: {
        shell: box('[data-testid="app-shell"]'),
        sidebar: box('[data-testid="shell-sidebar"]'),
        topBar: box('header.top-bar'),
        contact: box('[data-testid="people-detail-page"]'),
        contactPrimary: box('.brief-contact__primary'),
        contactRail: box('.brief-contact__rail'),
        contactHeader: box('.contact-header'),
        contactHeaderControls: box('.brief-contact__detail-actions'),
        contactHistory: box('[data-testid="contact-history"]'),
        nextEvent: box('[data-testid="contact-upcoming-events"]'),
        nextEventCard: box('.contact-upcoming__event'),
        contactAsk: box('[data-testid="contact-rail-ask"]'),
        askQuestion: box('.contact-ask .ask-turn--user'),
        askAnswer: box('.contact-ask .ask-answer__text'),
        askComposer: box('.contact-ask .ask-composer'),
        contactComposer: box('.contact-reply__frame'),
        contactThread: box('[data-testid="contact-rail-slack"]'),
        chatHeader: box('.chat-conversation-header'),
        chatHeaderControls: box('.chat-conversation-header__controls'),
        chatHistory: box('[data-testid="chat-history"]'),
        chatThread: box('[data-testid="chat-thread-history"]'),
        inboxList: box('.brief-inbox__list-pane'),
        inboxReader: box('.brief-inbox__reader-pane'),
        inboxReaderHeader: box('.reader-pane-header--messages'),
        inboxChat: box('[data-testid="inbox-chat-history"]'),
        date: box('.reader-chat-day'),
        whatsappQuote: box('.chat-message__quote'),
        whatsappQuoteRow: box('.chat-message--whatsapp:has(.chat-message__quote)'),
        whatsappQuoteBubble: box('.chat-message--whatsapp:has(.chat-message__quote) .chat-message__bubble'),
        whatsappQuoteActions: box('.chat-message--whatsapp:has(.chat-message__quote) .chat-message-actions'),
        whatsappComposerQuote: box('.chat-composer__quote'),
        inboxReply: box('.inbox-reply-toggle'),
        inboxDiscussion: box('[data-testid="inbox-thread-history"]'),
        firstMessage: box('[data-chat-record]'),
        firstContactRow: box('[data-testid="contact-history"] [data-row-id]'),
        contactRowAvatar: bounds(
          contactRow?.querySelector('.contact-conversation__avatar .avatar, .chat-message__avatar .avatar') ?? null,
        ),
        contactRowSender: bounds(
          contactRow?.querySelector('.contact-conversation__sender, .chat-message__content > header') ?? null,
        ),
        contactRowBody: bounds(
          contactRow?.querySelector('.contact-conversation__bubble, .chat-message__bubble') ?? null,
        ),
        contactRowReactions: bounds(
          contactRow?.querySelector('[data-testid="message-reactions"], .chat-reactions') ?? null,
        ),
        contactRowSummary: bounds(
          contactRow?.querySelector('.chat-message__thread-summary, .contact-conversation__thread-summary') ?? null,
        ),
        selectedSlackRow: bounds(selectedSlackRow ?? null),
        selectedSlackAvatar: bounds(selectedSlackRow?.querySelector('.chat-message__avatar .avatar') ?? null),
        selectedSlackSender: bounds(selectedSender),
        selectedSlackBody: bounds(selectedBody),
        selectedSlackTextLine: bounds(selectedTextLine),
        selectedSlackReactions: bounds(selectedReactions),
        selectedSlackSummary: bounds(selectedSummary),
        messageAvatar: bounds(messageRow?.querySelector('.chat-message__avatar .avatar') ?? null),
        messageSender: bounds(messageRow?.querySelector('.chat-message__content > header') ?? null),
        messageBody: bounds(messageRow?.querySelector('.chat-message__bubble') ?? null),
        messageReactions: bounds(
          messageRow?.querySelector('[data-testid="message-reactions"], .chat-reactions') ?? null,
        ),
        messageSummary: bounds(messageRow?.querySelector('.chat-message__thread-summary, .reader-discussion') ?? null),
        chatThreadHeader: box('.chat-thread-pane__heading'),
        chatThreadComposer: box('.chat-thread-pane .chat-composer'),
        chatThreadFirstAvatar: box('.chat-thread-pane .chat-message__avatar .avatar'),
        contactThreadHeader: box('[data-testid="contact-rail-slack"] .chat-thread-pane__heading'),
        contactThreadComposer: box('[data-testid="contact-rail-slack"] .chat-composer'),
        composer: box('.chat-composer'),
      },
      selectedSlackSpacing: {
        senderToBody: verticalGap(selectedSender, selectedBody),
        textToReactions: verticalGap(selectedTextLine, selectedReactions),
        reactionsToSummary: verticalGap(selectedReactions, selectedSummary),
      },
      styles: {
        heading: style('h1'),
        message: style('.chat-message__bubble, .contact-conversation__bubble'),
        metadata: style('.chat-message time, .contact-conversation__footer'),
        divider: style('.brief-contact__rail, .brief-inbox__reader-pane'),
      },
      visible: {
        eventExpanded:
          document
            .querySelector('[data-testid="contact-upcoming-events"] button[aria-expanded]')
            ?.getAttribute('aria-expanded') ?? null,
        contactThreadOpen: document.querySelector('.brief-contact__layout')?.getAttribute('data-thread-open') ?? null,
        askDraft:
          (
            document.querySelector(
              '[data-testid="contact-rail-ask"] [data-testid="ask-question"]',
            ) as HTMLTextAreaElement | null
          )?.value ?? null,
        quote: document.querySelector('.chat-message blockquote')?.textContent ?? null,
        replies: [
          ...document.querySelectorAll('.chat-message__thread-summary, .contact-conversation__thread-summary'),
        ].map((node) => node.textContent?.trim()),
        slackRootRendered: [...document.querySelectorAll('[data-testid="contact-history"] [data-row-id]')].some((row) =>
          row.textContent?.includes('I can take the status update for the pilot.'),
        ),
        contactScrollTop:
          document.querySelector('[data-testid="contact-history"] [data-virtuoso-scroller]')?.scrollTop ?? null,
        messageQuoteInViewport: intersectsViewport(document.querySelector('.chat-message blockquote button')),
        composerQuoteInViewport: intersectsViewport(document.querySelector('[aria-label="Remove quote"]')),
      },
    };
  });
}

test('capture six source timeline states at three widths and native 200% zoom', async ({}, info) => {
  test.setTimeout(600_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  const model = new ScriptedModel();
  await model.start();
  const anchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
  await seedRetainedAppleFixtures(profile, {
    imessage: process.platform === 'win32',
    imessageScenario: 'source-timeline-reference',
    upcomingContactEvents: true,
    now: Number(anchor),
  });
  let app: Awaited<ReturnType<typeof launchSlackFixtureForTest>> | undefined;
  const measured: Record<string, Awaited<ReturnType<typeof geometry>>> = {};
  const sql = <T>(query: string, ...params: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all(...params) as T[];
    } finally {
      db.close();
    }
  };
  try {
    app = await launchSlackFixtureForTest({
      profileDir: profile,
      fixtureEnv: {
        BRIEF_SLACK_FIXTURE: '1',
        BRIEF_WHATSAPP_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: anchor,
        IMSG_STUB_SCENARIO: 'source-timeline-reference',
        BRIEF_LLM_LLAMACPP_URL: model.url,
        ANTHROPIC_API_KEY: '',
        LLMAPI_API_KEY: '',
      },
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize(SIZES[0]);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'light');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    const capture = async (state: string, check: () => Promise<void>) => {
      for (const size of SIZES) {
        await page.setViewportSize({ width: size.width, height: size.height });
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size.width);
        await check();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        const name = `${state}-${size.name}`;
        measured[name] = await geometry(page);
        expect(measured[name].scrollWidth).toBeLessThanOrEqual(size.width + 1);
        await page.screenshot({
          path: info.outputPath(`${name}.png`),
          scale: 'css',
          animations: 'disabled',
          caret: 'hide',
        });
      }
      const tallHeight = state.startsWith('contact-') ? 1144 : 900;
      await page.setViewportSize({ width: 1024, height: tallHeight });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1024);
      if (state.startsWith('contact-')) {
        await page.getByTestId('people-detail-page').evaluate((surface) => {
          for (let node: HTMLElement | null = surface; node; node = node.parentElement) node.scrollTop = 0;
        });
      }
      await check();
      const tallName = `${state}-compact-tall`;
      measured[tallName] = await geometry(page);
      expect(measured[tallName].scrollWidth).toBeLessThanOrEqual(1025);
      await page.screenshot({
        path: info.outputPath(`${tallName}.png`),
        scale: 'css',
        animations: 'disabled',
        caret: 'hide',
      });
      if (state === 'whatsapp-chat' || state === 'messages-inbox-details') {
        await page.setViewportSize({ width: 390, height: 900 });
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(390);
        await check();
        const narrowTallName = `${state}-narrow-tall`;
        measured[narrowTallName] = await geometry(page);
        expect(measured[narrowTallName].scrollWidth).toBeLessThanOrEqual(391);
        await page.screenshot({
          path: info.outputPath(`${narrowTallName}.png`),
          scale: 'css',
          animations: 'disabled',
          caret: 'hide',
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await app!.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setContentSize(1440, 900);
        window.webContents.setZoomFactor(2);
      });
      try {
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
        await check();
        const name = `${state}-zoom200`;
        measured[name] = await geometry(page);
        expect(measured[name].scrollWidth).toBeLessThanOrEqual(721);
        await page.screenshot({
          path: info.outputPath(`${name}.png`),
          scale: 'css',
          animations: 'disabled',
          caret: 'hide',
        });
      } finally {
        await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    };

    if (process.platform !== 'win32') {
      const state = await page.evaluate(() => window.brief.connectConnector('imessage'));
      expect(state.status).toBe('connected');
    }
    // The fixture Slack web client (task 17.6) with the removed `source-timelines` corpus; the picker saved as it came.
    const fixtureApp = app as unknown as ElectronApplication;
    await connectSlackFixtureWith(fixtureApp, page, profile, () =>
      addSlackCorpus(fixtureApp, SLACK_ACME.team, sourceTimelinesCorpus(Number(anchor))),
    );
    await chooseDefaultSlackCorpus(page, slackAccountId(profile, SLACK_ACME), ['D1ANA', 'G1TRIO', 'C1DESIGN']);
    await slackFirstImportDone(profile);
    for (const source of ['slack', 'imessage'] as const) {
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === source)?.count ??
            0,
          { timeout: 60_000 },
        )
        .toBeGreaterThan(0);
    }
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'slack')?.phase,
        { timeout: 60_000 },
      )
      .toBe('complete');
    // The fixture WhatsApp Web (task 17.8) with Anna Lopez's chat and the removed scenario's "Weekend plans" group.
    await connectWhatsappFixtureWith(fixtureApp, page, profile, [
      annaLopezChat(Date.now()),
      weekendPlansChat(Number(anchor)),
    ]);
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'whatsapp')?.count ??
          0,
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0);
    await info.attach('contact-thread-fixture', {
      body: 'The fixture group DM includes Anna, Maya and the connected account. The original, replies and roster are acquired fixture records.',
      contentType: 'text/plain',
    });

    const anna = () =>
      page.evaluate(async () => {
        const { items } = await window.brief.listContactsPage({ limit: 100, filter: 'all' });
        for (const contact of items) {
          if (contact.displayName !== 'Anna Lopez') continue;
          const counts = await window.brief.getContactSourceCounts(contact.id);
          if ((counts.slack ?? 0) > 0 && (counts.imessage ?? 0) > 0 && (counts.whatsapp ?? 0) > 0) return contact.id;
        }
        return null;
      });
    await expect.poll(anna, { timeout: 90_000 }).not.toBeNull();
    const annaId = (await anna())!;
    const evidence = await page.evaluate(async (id) => {
      const { items } = await window.brief.listContactInteractions(id, {
        limit: 50,
        sources: ['slack'],
        scope: 'exchanges',
      });
      return {
        original: items.find((item) => item.preview?.includes('I can take the status update'))?.recordId ?? null,
        reply: items.find((item) => item.preview?.includes('I’ll cover the rollout checklist'))?.recordId ?? null,
      };
    }, annaId);
    expect(evidence.original).toBeTruthy();
    expect(evidence.reply).toBeTruthy();
    const answerText =
      'Ask Anna to review the fallback section before Monday’s check-in. She also offered to give the pilot status update.';
    const answer = `${answerText}\n\n{{cite:content:${evidence.original}}} {{cite:content:${evidence.reply}}}`;
    model.script((request) => {
      if (!request.tools?.length) return text(answer);
      return request.messages.at(-1)?.role === 'user'
        ? toolCall('get_record', { ids: [evidence.original, evidence.reply] })
        : text(answer);
    });
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'llamacpp' } }));
    await route(page, `/contact/${encodeURIComponent(annaId)}`);
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    const event = page.getByTestId('contact-upcoming-events');
    const history = page.getByTestId('contact-history');
    const historyScroller = history.locator('[data-virtuoso-scroller]').first();
    const showSlackRoot = async (): Promise<boolean> => {
      for (let attempt = 0; attempt < 5; attempt++) {
        await historyScroller.evaluate((scroller) => {
          scroller.scrollTop = 0;
        });
        try {
          await expect(history.getByText('I can take the status update for the pilot.').first()).toBeInViewport({
            timeout: 1_200,
          });
          return true;
        } catch {
          // Virtuoso can re-anchor to the bottom while the viewport changes.
        }
      }
      return false;
    };
    const eventDisclosure = event.locator('button[aria-expanded]');
    await expect(event).toContainText('Fixture design review');
    if ((await eventDisclosure.getAttribute('aria-expanded')) === 'false') await eventDisclosure.click();
    await expect(eventDisclosure).toHaveAttribute('aria-expanded', 'true');
    const askDraft = page.getByTestId('contact-rail-ask').getByTestId('ask-question');
    await askDraft.fill('What should I follow up on with Anna?');
    await askDraft.press('Enter');
    const ask = page.getByTestId('contact-rail-ask');
    await expect(ask).toContainText(answerText, { timeout: 30_000 });
    const sources = ask.getByRole('button', { name: 'Sources, 2' });
    await expect(sources).toBeVisible();
    await sources.click();
    await expect(ask.getByTestId('ask-answer-sources').getByRole('link')).toHaveCount(2);
    await sources.click();
    await expect(sources).toHaveAttribute('aria-expanded', 'false');
    const reply = page.getByRole('region', { name: 'Reply to Anna' });
    if (!(await reply.getByRole('button', { name: /Reply on Slack DM/ }).count())) {
      await reply.getByRole('button', { name: /^Reply on/ }).click();
      await page.getByRole('menuitemradio', { name: /Slack DM/ }).click();
    }
    await expect(reply.getByRole('button', { name: /Reply on Slack DM/ })).toBeVisible();
    if ((await eventDisclosure.getAttribute('aria-expanded')) === 'false') await eventDisclosure.click();
    await capture('contact-next-event', async () => {
      await expect(eventDisclosure).toHaveAttribute('aria-expanded', 'true');
      await expect(event).toContainText('Fixture design review');
      await expect(page.getByTestId('contact-rail-ask')).toBeVisible();
      await expect(ask).toContainText(answerText);
      await expect(page.getByTestId('contact-history').locator('[data-row-id]').first()).toBeVisible();
      if ((await page.evaluate(() => innerWidth)) >= 800) await showSlackRoot();
      if ((await page.evaluate(() => innerWidth)) < 800) await event.scrollIntoViewIfNeeded();
    });

    await askDraft.fill('What did we agree to cover in the pilot update?');
    if ((await eventDisclosure.getAttribute('aria-expanded')) === 'true') await eventDisclosure.click();
    const allTab = page.getByRole('tab', { name: /^All/ });
    await expect(allTab).toHaveAttribute('aria-selected', 'true');
    await expect(history.locator('[data-row-id]').first()).toBeVisible({ timeout: 15_000 });
    if (!(await showSlackRoot())) {
      const slackTab = page.getByRole('tab', { name: /^Slack/ });
      await slackTab.click();
      await expect(slackTab).toHaveAttribute('aria-selected', 'true');
    }
    await page.screenshot({ path: info.outputPath('contact-before-thread.png'), scale: 'css' });
    writeFileSync(
      info.outputPath('slack-contact-debug.json'),
      JSON.stringify(
        {
          rows: await page.evaluate(
            (id) =>
              window.brief.listContactInteractions(id, {
                limit: 50,
                sources: ['slack'],
                scope: 'exchanges',
              }),
            annaId,
          ),
          visible: await history.locator('[data-row-id]').allTextContents(),
          design: sql<unknown>(
            "SELECT record_id,conversation_id,ts,thread_ts,direction FROM slack_messages WHERE conversation_id='C1DESIGN' ORDER BY ts DESC LIMIT 12",
          ),
        },
        null,
        2,
      ),
    );
    const summary = history
      .locator(`[data-row-id="${evidence.original}"]`)
      .getByRole('button', { name: /\b\d+ (?:reply|replies)\b/ });
    await expect(summary).toBeVisible();
    await summary.click();
    await capture('contact-slack-thread', async () => {
      await page.locator('header.top-bar').hover({ position: { x: 1, y: 1 } });
      await expect(page.getByTestId('contact-rail-slack')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Close thread' })).toBeVisible();
      await expect(page.getByTestId('contact-rail-slack')).toContainText('I can take the status update for the pilot.');
      await expect(page.getByTestId('contact-rail-slack')).toContainText('I’ll cover the rollout checklist');
      await expect(
        page.getByTestId('contact-rail-slack').getByRole('textbox', { name: 'Reply message' }),
      ).toBeVisible();
      await expect(page.getByTestId('contact-rail-ask')).toBeHidden();
    });
    await page.getByRole('button', { name: 'Close thread' }).click();
    if ((await allTab.getAttribute('aria-selected')) === 'false') await allTab.click();
    await capture('contact-ask-restored', async () => {
      await expect(page.getByTestId('contact-rail-ask')).toBeVisible();
      await expect(askDraft).toHaveValue('What did we agree to cover in the pilot update?');
      await expect(eventDisclosure).toHaveAttribute('aria-expanded', 'false');
      await expect(ask).toContainText(answerText);
      if ((await page.evaluate(() => innerWidth)) >= 800) await showSlackRoot();
      if ((await page.evaluate(() => innerWidth)) < 800) await askDraft.scrollIntoViewIfNeeded();
    });

    const slackConversation = await page.evaluate(async () =>
      (await window.brief.chatConversations({ scope: { sources: ['slack'], accountIds: [] } })).items.find(
        (item) => item.nativeConversationId === 'G1TRIO',
      ),
    );
    const root = sql<{ ts: string }>(
      "SELECT ts FROM slack_messages WHERE conversation_id='G1TRIO' AND body LIKE 'I can take the status update%' LIMIT 1",
    )[0];
    expect(slackConversation).toBeTruthy();
    expect(root).toBeTruthy();
    await route(page, conversationHref(slackConversation!, undefined, root!.ts));
    await expect(page.getByRole('complementary', { name: 'Thread' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('chat-thread-before-assertion.png'), scale: 'css' });
    writeFileSync(
      info.outputPath('chat-thread-debug.json'),
      JSON.stringify(
        await page.evaluate(() => {
          const rail = document.querySelector('aside[aria-label="Thread"]');
          const list = rail?.querySelector('.chat-history__list');
          const scroller = rail?.querySelector('[data-virtuoso-scroller]');
          return {
            text: rail?.textContent,
            rows: [...(rail?.querySelectorAll('[data-chat-record]') ?? [])].map((row) => ({
              id: row.getAttribute('data-chat-record'),
              text: row.textContent,
              box: row.getBoundingClientRect().toJSON(),
            })),
            list: list && { height: list.clientHeight, scrollHeight: list.scrollHeight, scrollTop: list.scrollTop },
            scroller: scroller && {
              height: scroller.clientHeight,
              scrollHeight: scroller.scrollHeight,
              scrollTop: scroller.scrollTop,
            },
            status: [...(rail?.querySelectorAll('[role="alert"], [role="status"]') ?? [])].map(
              (node) => node.textContent,
            ),
          };
        }),
        null,
        2,
      ),
    );
    await capture('chat-slack-thread', async () => {
      await page.locator('header.top-bar').hover({ position: { x: 1, y: 1 } });
      const rail = page.getByRole('complementary', { name: 'Thread' });
      await expect(page.getByTestId('chat-thread-history')).toBeVisible();
      const mainHistory = page.getByTestId('chat-history');
      if (await mainHistory.isVisible())
        await expect(mainHistory.locator('[data-chat-record]').first()).toBeVisible({ timeout: 15_000 });
      await expect(rail.getByRole('textbox', { name: 'Reply message' })).toBeVisible();
      await rail.locator('[data-virtuoso-scroller]').evaluate((scroller) => {
        scroller.scrollTop = 0;
      });
      await expect(rail.getByText('I can take the status update for the pilot.')).toBeVisible();
      await rail.locator('[data-virtuoso-scroller]').evaluate((scroller) => {
        scroller.scrollTop = scroller.scrollHeight;
      });
      await expect(rail.getByText('Thanks. I’ll cover the rollout checklist right after.')).toBeVisible();
    });

    const quoted = sql<{ id: string; chat: string }>(
      "SELECT record_id id, chat_jid chat FROM whatsapp_messages WHERE message_id='weekend-confirmed'",
    )[0];
    expect(quoted).toBeTruthy();
    const wa = await page.evaluate(async () =>
      (await window.brief.chatConversations({ scope: { sources: ['whatsapp'], accountIds: [] } })).items.find(
        (item) => item.count > 0,
      ),
    );
    expect(wa).toBeTruthy();
    await route(page, conversationHref({ ...wa!, nativeConversationId: quoted!.chat }));
    const quotedRow = page.locator(`[data-chat-record="${quoted!.id}"]`);
    await expect(quotedRow.locator('blockquote button')).toBeVisible();
    await quotedRow.hover();
    await quotedRow.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    await page.getByRole('textbox', { name: 'Message', exact: true }).evaluate((field) => field.blur());
    await capture('whatsapp-chat', async () => {
      await expect(page.getByTestId('chat-history')).toBeVisible();
      const quoteButton = quotedRow.locator('blockquote button');
      await expect(quotedRow.locator('blockquote button')).toBeVisible();
      await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Remove quote' })).toBeVisible();
      if ((await page.evaluate(() => innerHeight)) >= 880) {
        await page
          .getByTestId('chat-history')
          .locator('[data-virtuoso-scroller]')
          .first()
          .evaluate((scroller) => {
            scroller.scrollTop = 0;
          });
        await expect(quoteButton).toBeInViewport();
        await quotedRow.hover({ position: { x: 8, y: 6 } });
      }
      if (await page.evaluate(() => innerWidth === 390 && innerHeight === 900)) {
        await expect(quotedRow.locator('blockquote button')).toBeInViewport();
        await expect(page.getByRole('button', { name: 'Remove quote' })).toBeInViewport();
      }
      if ((await page.evaluate(() => innerWidth)) === 720)
        await page.getByRole('button', { name: 'Remove quote' }).scrollIntoViewIfNeeded();
    });

    await route(page, '/inbox?source=imessage&mode=standard');
    const messagesRow = page.getByTestId('inbox-row').filter({ hasText: 'Jonas Berg' });
    const nextMessagesPage = page.getByTestId('page-next');
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    for (let pageNumber = 1; pageNumber < 4 && !(await messagesRow.count()); pageNumber++) {
      if (!(await nextMessagesPage.isEnabled())) break;
      await nextMessagesPage.click();
      await expect(page.getByTestId('page-label')).toHaveAttribute('data-page', String(pageNumber + 1));
      await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    }
    await expect(messagesRow).toBeVisible();
    await messagesRow.click();
    await expect(page.getByTestId('inbox-chat-history')).toBeVisible();
    await page.getByRole('button', { name: 'Expand reader', exact: true }).click();
    const messagesHistory = page.getByTestId('inbox-chat-history');
    const messagesList = messagesHistory.locator('.inbox-history-list').first();
    measured['messages-expanded-layout'] = await geometry(page);
    await expect(messagesList).toBeVisible();
    await messagesList.hover();
    await page.mouse.wheel(0, -3_000);
    await page.screenshot({ path: info.outputPath('messages-before-assertion.png'), scale: 'css' });
    writeFileSync(
      info.outputPath('messages-debug.json'),
      JSON.stringify(
        await messagesHistory.evaluate((history) => ({
          text: history.textContent,
          rows: [...history.querySelectorAll('[data-chat-record]')].map((row) => ({
            id: row.getAttribute('data-chat-record'),
            text: row.textContent,
          })),
          scrollers: [...history.querySelectorAll('*')]
            .filter((node) => node.scrollHeight > node.clientHeight + 10)
            .map((node) => ({
              className: node.className,
              height: node.clientHeight,
              scrollHeight: node.scrollHeight,
              scrollTop: node.scrollTop,
            })),
        })),
        null,
        2,
      ),
    );
    const disclosure = messagesHistory.locator('.inbox-reply-toggle').first();
    await expect(disclosure).toBeVisible();
    if ((await disclosure.getAttribute('aria-expanded')) !== 'true') await disclosure.click();
    await messagesList.evaluate((scroller) => {
      scroller.scrollTop = 0;
    });
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    const messagesReply = messagesHistory.locator('[data-chat-record]').filter({ hasText: 'Thanks. See you there!' });
    await expect(page.getByTestId('inbox-thread-history')).toContainText('See you on Saturday.');
    await capture('messages-inbox-details', async () => {
      await messagesList.evaluate((scroller) => {
        scroller.scrollTop = 0;
      });
      await expect(page.getByTestId('inbox-thread-history')).toBeVisible();
      await expect(page.locator('.brief-inbox__reader-pane [data-chat-record]').first()).toBeVisible();
      await expect(page.getByTestId('inbox-thread-history')).toContainText('See you on Saturday.');
      await expect(messagesHistory.locator('.message-reactions').first()).toBeVisible();
      await expect(messagesHistory.getByText('meeting-map.png').first()).toBeVisible();
      if ((await page.evaluate(() => innerHeight)) >= 880) await messagesReply.first().hover();
    });
  } finally {
    writeFileSync(info.outputPath('geometry.json'), JSON.stringify(measured, null, 2));
    await app?.close();
    await model.stop();
    owner.cleanup();
  }
});
