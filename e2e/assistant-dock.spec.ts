/**
 * The six right-of-Search states, captured over native Inbox and Ask owners. Gmail and Slack go through the browser
 * session (add-browser-session-sources tasks 17.1 and 17.5): the fixture Gmail web app holds the dock's 10 messages in
 * place of its own mail, and the fixture Slack web client gets the #finance-sync thread, both before the sign-ins.
 */
import { expect, test, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAskLab } from './helpers/askLab';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  gmailImportComplete,
  type FixtureGmailMessage,
} from './helpers/gmailFixtureMail';
import {
  chooseSlackConversations,
  connectSlackFixture,
  SLACK_ACME,
  slackAccountId,
} from './helpers/slackBrowserFixture';
import { settledInboxFixtures } from './helpers/inbox';
import { adoptTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { text, toolCall } from './helpers/scriptedModel';

/** The dock's mail (the removed gog fixture's `assistant-dock` corpus), newest at `fixtureDay`. */
function dockGmailMessages(fixtureDay: number): FixtureGmailMessage[] {
  const rows: Array<[string, string, string, string, number]> = [
    ['Anna Lindqvist', 'anna', 'Q3 pricing review', 'Can you send your recommendation before Thursday?', 0],
    ['Priya Shah', 'priya', 'Platform lead shortlist', 'Three candidates are ready for your screen this week.', 92],
    ['Maya Patel', 'maya', 'Release testing', 'The migration dry run failed again on the large accounts.', 28],
    [
      'Tomás Ortega',
      'tomas',
      'Launch date risk',
      'If the tool is not ready by the 20th, the 30th will not hold.',
      1440,
    ],
    ['Leo Marsh', 'leo', 'Migration checklist', 'The checklist is good for the first cohort.', 7 * 1440],
    ['Riley Chen', 'riley', 'Site walkthrough', 'Can you do Saturday morning for the site walkthrough?', 65],
    ['Dana Whitfield', 'dana', 'Design review', 'We can make the call on the nav ourselves if you agree.', 1500],
    ['Sam Okafor', 'sam', 'Dinner on Thursday', 'Dinner on Thursday? I booked the place near the station.', 130],
    ['Nina Castell', 'nina', 'Board pre-read', 'Please confirm that you received the pre-read.', 5 * 1440],
    ['Hugo Brandt', 'hugo', 'Lease renewal', 'The landlord needs a signature before month end.', 6 * 1440],
  ];
  return rows.map(([name, mailbox, subject, snippet, minutes], index) => ({
    id: `18c00000000005a${index}`,
    from: `${name} <${mailbox}@example.com>`,
    subject,
    snippet,
    text: index === 0 ? `Hi,\n\n${snippet} I’d like to include it in the pricing review.\n\nThanks, Anna` : snippet,
    minutesAgo: (Date.now() - (fixtureDay - minutes * 60_000)) / 60_000,
    labelIds: index === 0 ? ['INBOX'] : ['INBOX', 'UNREAD'],
  }));
}

/**
 * #finance-sync (the removed Slack fixture's `assistant-dock` scenario): Jonas Berg's followed thread about the tier
 * table, with Anna Lindqvist's and his own reply. `now` is the old stub's clock, 22 minutes before `fixtureDay`.
 */
function addFinanceSync(app: ElectronApplication, now: number): Promise<void> {
  const ts = (minutesAgo: number) => `${Math.floor((now - minutesAgo * 60_000) / 1000)}.000100`;
  const parent = ts(19);
  return app.evaluate(
    (_electron, added) =>
      (
        globalThis as unknown as {
          __briefBrowserFixture: { slack: { addConversation(team: string, added: unknown): void } };
        }
      ).__briefBrowserFixture.slack.addConversation('T0001', added),
    {
      conversation: { id: 'C3ENG', name: 'finance-sync', kind: 'private', member: true, starred: true },
      users: [
        {
          id: 'U1ANA',
          name: 'anna',
          real_name: 'Anna Lindqvist',
          display_name: 'Anna Lindqvist',
          email: 'anna@example.com',
          title: 'Designer',
        },
        {
          id: 'U2DEV',
          name: 'dev',
          real_name: 'Jonas Berg',
          display_name: 'Jonas Berg',
          email: 'dev@fixture.example',
          title: 'Engineer',
        },
      ],
      messages: [
        {
          ts: parent,
          user: 'U2DEV',
          text: 'The finance team needs the tier table before the Berlin deck locks.',
          thread_ts: parent,
        },
        { ts: ts(16), user: 'U1ANA', text: 'I’ll check the estimates this morning.', thread_ts: parent },
        { ts: ts(12), user: 'U2DEV', text: 'Thanks. I can add them to the deck after lunch.', thread_ts: parent },
      ],
      followed: [parent],
    },
  );
}

test('capture six right-of-Search states using native Inbox and Ask owners', async () => {
  test.setTimeout(240_000);
  const lab = await createAskLab();
  const output = resolve('test-results/assistant-dock/actual');
  mkdirSync(output, { recursive: true });
  try {
    const fixtureDay = new Date();
    fixtureDay.setHours(10, 22, 0, 0);
    if (fixtureDay.getTime() > Date.now()) fixtureDay.setDate(fixtureDay.getDate() - 1);
    writeFileSync(
      resolve(lab.vault, 'Design review · Meeting notes.md'),
      '# Design review · Meeting notes\n\nThe team agreed to test the shorter onboarding flow with five customers on Friday.',
    );
    writeFileSync(
      resolve(lab.vault, 'Onboarding checklist.md'),
      '# Onboarding checklist\n\nTest the shorter onboarding flow with five customers on Friday.\n',
    );
    const profile = resolve(lab.dir, 'profile');
    mkdirSync(profile);
    adoptTestProfile(profile);
    await seedRetainedAppleFixtures(profile, {
      upcomingContactEvents: true,
      eventTitles: ['Design review'],
      savedChats: [
        ['Summarize the design feedback', -1, 11, 6],
        ['Find the latest pricing notes', -1, 14, 30],
        ['Prepare for the kickoff', -1, 16, 15],
        ['Which threads need a reply?', 0, 9, 8],
      ].map((row) => {
        const timestamp = new Date(fixtureDay);
        timestamp.setDate(timestamp.getDate() + Number(row[1]));
        timestamp.setHours(Number(row[2]), Number(row[3]), 0, 0);
        return { question: String(row[0]), timestamp: timestamp.getTime() };
      }),
      now: fixtureDay.getTime(),
    });
    const priorities = [
      [
        'Land the Q3 pricing decision before Berlin.',
        ['recommendation before Thursday', 'finance team needs', 'deck after lunch'],
      ],
      ['Hire a platform lead so I stop owning eng calls.', ['Three candidates']],
      [
        'Don’t let the migration tool slip the launch date.',
        ['migration dry run', 'tool is not ready', 'checklist is good'],
      ],
      ['Be home Saturdays. No exceptions this quarter.', ['Saturday morning']],
      ['Get the team to decide without me in the room.', ['call on the nav']],
    ] as const;
    const matcher = resolve(profile, 'priority-match-fixture.json');
    writeFileSync(
      matcher,
      JSON.stringify(
        priorities.flatMap(([label, fragments]) =>
          fragments.map((contains) => ({ contains, answers: { [label]: 0.95 } })),
        ),
      ),
    );
    const page = await lab.launch({
      BRIEF_PRIORITY_MATCH_FIXTURE: matcher,
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_SLACK_FIXTURE: '1',
    });
    await page.clock.setFixedTime(new Date(fixtureDay.getTime() + 60 * 60_000));
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const capture = await page.evaluate(() => ({
      browser: navigator.userAgent,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: navigator.language,
      viewport: [innerWidth, innerHeight],
      scale: devicePixelRatio,
      fonts: [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family),
    }));
    writeFileSync(
      resolve(output, 'environment.json'),
      JSON.stringify(
        {
          ...capture,
          platform: process.platform,
          architecture: process.arch,
          fixtureDay: fixtureDay.toISOString(),
          baseCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
          workingTreeChanges: Boolean(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()),
        },
        null,
        2,
      ),
    );
    const shot = async (key: string) => {
      const groupDone = page.getByTestId('inbox-priority-done');
      // The group head shows the button on hover or focus only, so the key press opens it.
      if ((await groupDone.getAttribute('aria-expanded')) === 'false') await groupDone.press('Enter');
      await expect(
        page.locator('.brief-inbox__item[data-done-row]').filter({ hasText: 'Migration checklist' }),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expect(page.locator('.reader-target--flash')).toHaveCount(0, { timeout: 6000 });
      const bounds = await page
        .locator(
          '.top-bar, .assistant-launch, .assistant-dock-tools, .reader-pane-header, .reader-mail-envelope, .reader-pane-title, .reader-pane-title-line, .mail-reader__body, .inline-mail-reply, .reader-reply__target, .mail-composer__row, .mail-composer__footer, .inbox-conversation-reader, .inbox-chat-reader-host, .inbox-chat-history, .chat-thread-pane, .inbox-thread-original, .inbox-discussion, .inbox-history-list, .chat-message--slack, .assistant-question, .assistant-history-row, .assistant-transcript, .brief-inbox__row, .brief-inbox__group-band',
        )
        .evaluateAll((nodes) =>
          nodes
            .filter((n) => n.getBoundingClientRect().width > 0)
            .map((n) => {
              const { x, y, width, height } = n.getBoundingClientRect();
              return { element: n.className, x, y, width, height };
            }),
        );
      writeFileSync(resolve(output, key + '-layout.json'), JSON.stringify(bounds, null, 2));
      await page.screenshot({
        path: resolve(output, key + '.png'),
        scale: 'css',
        animations: 'disabled',
        caret: 'hide',
      });
    };
    const app = lab.app();
    await connectGoogleFixture(app, page, profile, undefined, {
      beforeSignIn: async () => {
        await clearFixtureMailbox(app);
        await addGmailMessages(app, dockGmailMessages(fixtureDay.getTime()));
      },
    });
    await gmailImportComplete(page);
    await settledInboxFixtures(page, ['gmail']);
    await addFinanceSync(app, fixtureDay.getTime() - 22 * 60_000);
    await connectSlackFixture(app, page, profile, SLACK_ACME);
    await chooseSlackConversations(page, slackAccountId(profile, SLACK_ACME), ['C3ENG']);
    await settledInboxFixtures(page, ['slack']);
    await lab.connect();
    await lab.selectBackend('ollama');
    await page.evaluate(
      async (labels) => {
        for (const [i, label] of labels.entries()) {
          const result = await window.brief.addPriority({ text: label, quadrant: 1 });
          if (result.ok && i < 2) await window.brief.setPriorityToday({ id: result.priority.id, marked: true });
        }
        for (const [name, email] of [
          ['Anna Lindqvist', 'anna@example.com'],
          ['Tomás Ortega', 'tomas@example.com'],
          ['Jonas Berg', 'dev@fixture.example'],
          ['Priya Shah', 'priya@example.com'],
          ['Maya Patel', 'maya@example.com'],
          ['Riley Chen', 'riley@example.com'],
          ['Dana Whitfield', 'dana@example.com'],
          ['Sam Okafor', 'sam@example.com'],
          ['Nina Castell', 'nina@example.com'],
          ['Hugo Brandt', 'hugo@example.com'],
          ['Leo Marsh', 'leo@example.com'],
        ] as const) {
          const contact = await window.brief.createContact({
            name,
            identities: [{ kind: 'email', value: email, placement: 'move' }],
          });
          await window.brief.setContactAttention(contact.contactId, 'always');
        }
        await window.brief.setInboxNavigation({
          ...(await window.brief.inboxNavigation()),
          filtersShown: false,
          filtersRowShown: false,
        });
      },
      priorities.map(([label]) => label),
    );
    // The pinned six Subframe frames show the explicitly expanded sidebar.
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.locator('.sidebar__inbox-link').click();
    const people = page.getByTestId('people-expander');
    if ((await people.getAttribute('aria-expanded')) === 'true') await people.click();
    const completed = page.locator('.brief-inbox__item').filter({ hasText: 'Migration checklist' });
    await completed.hover();
    await completed.getByTestId('inbox-row-done').click();
    await page.getByTestId('toast-action').press('Escape');
    const email = page.getByTestId('inbox-row').filter({ hasText: 'Q3 pricing review' }).first();
    await email.click();
    const showCompleted = page.getByTestId('inbox-priority-done');
    if ((await showCompleted.getAttribute('aria-expanded')) === 'false') await showCompleted.press('Enter');
    await expect(completed).toBeVisible();
    const row = page.locator('.inline-mail-actions');
    for (const [i, label] of ['Reply', 'Reply all', 'Forward'].entries())
      await expect(row.getByRole('button').nth(i)).toHaveAccessibleName(label);
    await shot('1');
    await row.getByRole('button', { name: 'Reply', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'editable markdown' });
    await expect(editor).toBeVisible();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const dock = page.locator('#assistant-dock');
    await expect(dock.locator('.ask-question')).toHaveText('Which threads need a reply?');
    await dock.getByRole('button', { name: 'New chat' }).click();
    await expect(dock.getByText('Which threads are waiting on me?')).toBeVisible();
    const shortHeight = (await editor.boundingBox())!.height;
    await shot('2a');
    const draft = [
      'Hi Anna,',
      'I recommend keeping the base tier unchanged for the first cohort. We can test the revised team tier with the next five customers and compare their feedback before the Berlin review.',
      'For Thursday, I’ll bring the current tier table, the proposed limits, and the two cases where the change would affect an existing customer. That should give us enough detail to decide which changes belong in this release.',
      'Could you flag any assumptions you want called out in the recommendation?',
      'For the review, I suggest we start with one small account and one larger account. The smaller account will show whether the base allowance covers a normal week. The larger one will show where support costs start to change.',
      'If those examples look right, I can circulate a one-page summary before Thursday.',
    ].join('\n\n');
    await editor.click();
    await page.keyboard.insertText(draft);
    await expect(page.locator('.inline-mail-reply .mail-composer__send')).toBeEnabled({ timeout: 20_000 });
    await expect(page.locator('.inline-mail-reply .mail-composer__status')).toContainText('Saved to Gmail', {
      timeout: 20000,
    });
    await editor.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
    // Moving the caret to the beginning scrolls the reader and changes the space available to the editor.
    // Compare the popover against the settled caret position.
    await editor.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          let previous = '';
          let steady = 0;
          function frame() {
            const bounds = el.getBoundingClientRect();
            const next = [bounds.y, bounds.height, el.scrollTop].join(',');
            steady = next === previous ? steady + 1 : 0;
            previous = next;
            if (steady >= 8) resolve();
            else requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        }),
    );
    const mailBounds = await editor.boundingBox();
    const transcriptBounds = await dock.locator('.assistant-transcript').boundingBox();
    const before = await dock.getByRole('textbox', { name: 'Question for Assistant' }).boundingBox();
    await dock.getByRole('button', { name: 'Add context' }).click();
    await expect(page.getByRole('textbox', { name: 'Search Brief for context' })).toBeVisible();
    expect(await dock.getByRole('textbox', { name: 'Question for Assistant' }).boundingBox()).toEqual(before);
    await expect(page.locator('.assistant-context-menu').getByText('Meeting', { exact: true }).first()).toBeVisible();
    expect((await editor.boundingBox())!.height).toBeGreaterThan(shortHeight);
    expect(await editor.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    expect(await editor.boundingBox()).toEqual(mailBounds);
    expect(await dock.locator('.assistant-transcript').boundingBox()).toEqual(transcriptBounds);
    await shot('2b');
    await page.keyboard.press('Escape');
    const assistantHeading = page.locator('.assistant-dock-title');
    const collapseDock = assistantHeading.getByRole('button', { name: 'Collapse Assistant', exact: true });
    const launchDock = page.getByRole('button', { name: 'Assistant', exact: true });
    const dockQuestion = dock.getByRole('textbox', { name: 'Question for Assistant' });
    const hostUrl = page.url();
    await expect(dock.getByRole('button', { name: 'Close Assistant' })).toHaveCount(0);
    await expect(dock.getByRole('button', { name: 'Collapse Assistant' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Collapse Assistant', exact: true })).toHaveCount(1);
    await expect(collapseDock).toContainText('right_panel_close');
    const headingBounds = (await assistantHeading.boundingBox())!;
    const controlBounds = (await collapseDock.boundingBox())!;
    expect(headingBounds.x + headingBounds.width - (controlBounds.x + controlBounds.width)).toBeCloseTo(16, 0);
    await dockQuestion.fill('Keep this dock draft');
    await collapseDock.click();
    await expect(dock).toBeHidden();
    await expect(launchDock).toBeFocused();
    await expect(page).toHaveURL(hostUrl);
    await launchDock.click();
    await expect(dockQuestion).toHaveValue('Keep this dock draft');
    await dockQuestion.clear();
    await collapseDock.click();
    await expect(editor).toContainText('Hi Anna');
    await editor.fill('Hi Anna');
    await expect.poll(async () => (await editor.boundingBox())!.height).toBeLessThanOrEqual(shortHeight + 1);

    await page.getByTestId('inbox-row').filter({ hasText: '#finance-sync' }).first().click();
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    await expect(thread.or(page.getByTestId('chat-thread-summary')).first()).toBeVisible({ timeout: 25_000 });
    if (!(await thread.isVisible())) await page.getByTestId('chat-thread-summary').first().click();
    await expect(thread).toContainText('Berlin deck');
    await expect(page.getByRole('checkbox', { name: /Also send/ })).toHaveCount(0);
    await expect(thread.getByRole('textbox', { name: 'Reply message' })).toBeVisible();
    const reply = thread.locator('.inbox-history-list .chat-message--compact-reply').first();
    const checkReplySpacing = () =>
      expect
        .poll(() =>
          reply.evaluate((row) => {
            const avatar = row.querySelector('.avatar')!.getBoundingClientRect();
            const sender = row.querySelector('header strong')!.getBoundingClientRect();
            const body = row.querySelector('[data-testid="content-body"]')!.getBoundingClientRect();
            const history = row.closest('.inbox-history-list')!;
            return {
              inset: avatar.left - row.getBoundingClientRect().left >= 12,
              aligned: Math.abs(sender.left - body.left) <= 1,
              compact: body.top - sender.bottom <= 4,
              horizontalOverflow: history.scrollWidth - history.clientWidth,
            };
          }),
        )
        .toMatchObject({ inset: true, aligned: true, compact: true, horizontalOverflow: 0 });
    await checkReplySpacing();
    // A reply in the Thread has no Reply of its own: the Thread field is the target. Show more copies its text
    // (refine-dock-citations-and-inbox-controls D5). The Thread's original message keeps Reply.
    const replyText = (await reply.locator('[data-testid="content-body"]').first().innerText()).trim();
    await reply.hover();
    const replyActions = reply.getByRole('group', { name: 'Message actions' });
    await expect(replyActions.getByRole('button', { name: 'Mark unread' })).toBeVisible();
    await expect(replyActions.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
    await replyActions.getByRole('button', { name: 'Show more' }).click();
    await expect(page.getByRole('menuitem')).toHaveText([/Open record/, /Copy message/]);
    await page.getByRole('menuitem', { name: 'Copy message' }).click();
    await expect(page.getByText('Message copied.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(replyText.slice(0, 20));
    await expect(
      thread.locator('.inbox-thread-original').getByRole('button', { name: 'Reply', exact: true }),
    ).toHaveCount(1);
    await page.mouse.move(700, 20);
    await page.setViewportSize({ width: 900, height: 900 });
    await checkReplySpacing();
    await page.setViewportSize({ width: 1440, height: 1100 });
    await shot('4a');
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const question = dock.getByRole('textbox', { name: 'Question for Assistant' });
    for (const [term, match] of [
      // The fixture Google Calendar's Review event (the retained Apple Calendar event is no search hit on the browser
      // path since task 17.9).
      ['design review', /(^|\s)Review Meeting/],
      ['onboarding checklist', /onboarding checklist/i],
    ] as const) {
      await dock.getByRole('button', { name: 'Add context' }).click();
      const picker = page.locator('.assistant-context-menu');
      await picker.getByRole('textbox').fill(term);
      await picker.getByRole('button', { name: match }).first().click();
    }
    const note = lab.idOf('Design review · Meeting notes.md');
    expect(note).toBeTruthy();
    lab.model.script((request) =>
      request.messages.at(-1)?.role === 'user'
        ? toolCall('get_record', { ids: [note] })
        : text(
            'The team agreed to test the shorter onboarding flow with five customers on Friday. {{cite:content:' +
              note +
              '}}',
          ),
    );
    await question.fill('What did we decide?');
    await question.press('Enter');
    await expect(dock).toContainText('five customers on Friday');
    await dock.getByRole('button', { name: 'History', exact: true }).click();
    await dock.getByRole('button', { name: /^What did we decide/ }).click();
    await dock.locator('.assistant-chip').last().hover();
    await expect(dock.getByRole('button', { name: 'Remove Onboarding checklist' })).toHaveCSS('opacity', '1');
    await shot('4b');
    await thread.getByRole('textbox', { name: 'Reply message' }).fill('Unsent thread reply');
    await question.fill('Unsent assistant follow-up');
    await dock.getByRole('button', { name: 'Remove Onboarding checklist' }).click();
    await expect(dock.getByRole('button', { name: 'Remove Review' })).toBeAttached();
    await expect(question).toHaveValue('Unsent assistant follow-up');
    await expect(thread.getByRole('textbox', { name: 'Reply message' })).toHaveText('Unsent thread reply');
    await thread.getByRole('button', { name: /Close thread|Back to/ }).click();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await dock.getByRole('button', { name: 'History', exact: true }).click();
    await expect(dock.getByRole('textbox', { name: 'Search chats' })).toBeVisible();
    await expect(dock.getByRole('button', { name: /^What did we decide/ })).toBeVisible();
    await expect(dock.locator('.assistant-history strong')).toHaveCount(5);
    await expect(
      page
        .getByTestId('inbox-chat-history')
        .getByText('The finance team needs the tier table before the Berlin deck locks.'),
    ).toBeInViewport();
    await shot('5');
    await dock.getByRole('textbox', { name: 'Search chats' }).fill('kickoff');
    await expect(dock.locator('.assistant-history strong')).toHaveText(['Prepare for the kickoff']);
    await dock.getByRole('button', { name: /^Prepare for the kickoff/ }).click();
    await expect(dock.locator('.ask-question')).toHaveText('Prepare for the kickoff');
    const requests = lab.model.requests.length;
    const meetingId = lab.rows<{ id: string }>(
      "SELECT record_id id FROM google_calendar_events WHERE title='Review'",
    )[0]!.id;
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, meetingId);
    await dock.getByRole('button', { name: 'New chat' }).click();
    await dock.getByRole('button', { name: 'Which follow-ups are mine?' }).click();
    await expect(question).toHaveValue('Which follow-ups are mine?');
    expect(lab.model.requests).toHaveLength(requests);
    // inline-contact-mention-pill: the Contact chip stays in the question where @ was typed and wraps with it.
    await question.fill('Did ');
    await question.press('End');
    await page.keyboard.insertText('@maya pa');
    await expect(page.getByRole('option', { name: /^Maya Patel/ })).toBeVisible();
    await question.press('Enter');
    await page.keyboard.insertText(' confirm the venue for the Lisbon offsite and the dinner plan with everyone?');
    await expect(question).toHaveValue(
      /^Did @Maya\u00a0Patel\u2007+ confirm the venue for the Lisbon offsite and the dinner plan with everyone\?$/,
    );
    await expect(dock.locator('[data-testid="contact-mention"]')).toHaveCount(1);
    const dockChip = dock.locator('.inline-mention__layer [data-testid="contact-mention"]');
    await expect(dockChip).toHaveCount(1);
    const area = (await question.boundingBox())!;
    const chipBox = (await dockChip.boundingBox())!;
    expect(chipBox.height).toBeLessThanOrEqual(22);
    expect(chipBox.x).toBeGreaterThan(area.x + 20);
    expect(chipBox.y).toBeGreaterThanOrEqual(area.y);
    expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(area.y + area.height);
    expect(area.height).toBeGreaterThan(30);
    expect(lab.model.requests).toHaveLength(requests);
    await question.fill('Which follow-ups are mine?');
    await expect(dock.locator('[data-testid="contact-mention"]')).toHaveCount(0);
    await page.setViewportSize({ width: 600, height: 700 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(dock).toBeInViewport();
    await expect(collapseDock).toBeInViewport();
    await expect(page.locator('.shell__content')).toBeHidden();
    expect(await dock.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dock.getByRole('button', { name: 'Add context' }).click();
    await page.keyboard.press('Escape');
    await expect(dock.getByRole('button', { name: 'Add context' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dock).toBeHidden();
    await expect(page.getByRole('button', { name: 'Assistant', exact: true })).toBeFocused();
    await expect(page.getByTestId('content-detail')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.locator('.sidebar__inbox-link').click();
    await email.click();
    await row.getByRole('button', { name: 'Reply', exact: true }).click();
    const bodyBefore = await editor.innerText();
    const recipientsBefore = await page.locator('.inline-mail-reply .mail-composer__recipients').innerText();
    await page.locator('.inline-mail-reply').getByRole('button', { name: 'Write for me' }).click();
    await expect(question).toHaveValue('Help me draft a reply to this email.');
    await expect(dock.getByRole('button', { name: 'Remove Q3 pricing review' })).toBeAttached();
    expect(lab.model.requests).toHaveLength(requests);
    await collapseDock.click();
    expect(await editor.innerText()).toBe(bodyBefore);
    expect(await page.locator('.inline-mail-reply .mail-composer__recipients').innerText()).toBe(recipientsBefore);
  } catch (error) {
    if (lab.page) {
      await lab.page.screenshot({ path: resolve(output, 'failed-state.png') });
      console.error((await lab.page.locator('body').innerText()).slice(-3800));
    }
    throw error;
  } finally {
    await lab.cleanup();
  }
});
