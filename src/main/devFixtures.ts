import { teamsFixture, teamsPageFixture, teamsHistoryFixture } from './sources/microsoft/testing/teamsFixture';
import type { RowSummaryWording } from '../shared/web/types/priorities';
/**
 * The dev fixtures (BRIEF_*_FIXTURE), in one place (task 13.3): the only
 * production module that may import test doubles or fixture corpora
 * (tests/architecture/rules.ts). Production code reaches it only through the
 * port (src/main/devFixturePort.ts), installed by the composition roots:
 * main installs it in a dev build only, so a stray fixture variable on a
 * packaged install never swaps a real source for a fake.
 */
import { setTimeout as wait } from 'node:timers/promises';
import { appendFileSync, existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { BrowserProvider } from '../shared/web/browserSession';
import type { FixtureRoute } from '../shared/node/browser-session/testing/fixturePageServer.js';
import type { GmailWebState } from '../connectors/gmail/browser/__fixtures__/gmailWeb.js';
import type { AddedGmailMessage } from '../connectors/gmail/browser/__fixtures__/gmailWeb.js';
import type { AddedSlackConversation } from '../connectors/slack/browser/__fixtures__/slackWeb.js';
import type {
  BrowserFixtures,
  DevFixtures,
  GmailFixtureComposeOutcome,
  PriorityMatchFixture,
} from './devFixturePort.js';

/**
 * BRIEF_PRIORITY_MATCH_FIXTURE (add-inbox-priorities D13): reads the list of `{ contains, answers }` at `path` once.
 * A request is answered from the first entry whose `contains` is a case-sensitive substring of the message text, by
 * priority text; a priority that entry does not name, or every priority when no entry matches, answers 0. The file's
 * resolved location (links followed) must be inside `profileRoot`, the profile the app runs on: a variable exported in
 * a shell never writes scripted answers into another profile. A bad file throws an error that names the variable and
 * never the file's content.
 */
function priorityFixturePath(path: string, profileRoot: string, variable: string): string {
  const refuse = (reason: string): Error => new Error(`${variable} ${reason}`);
  if (!isAbsolute(path)) throw refuse('must be an absolute path');
  let real: string;
  let profile: string;
  try {
    real = realpathSync(path);
    profile = realpathSync(profileRoot);
  } catch {
    throw refuse('names a file that cannot be read');
  }
  const inside = relative(profile, real);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw refuse('must name a file inside the profile directory');
  }
  return real;
}

function priorityMatchFixture(path: string, profileRoot: string): PriorityMatchFixture {
  const refuse = (reason: string): Error => new Error(`BRIEF_PRIORITY_MATCH_FIXTURE ${reason}`);
  const real = priorityFixturePath(path, profileRoot, 'BRIEF_PRIORITY_MATCH_FIXTURE');
  let text: string;
  try {
    text = readFileSync(real, 'utf8');
  } catch {
    throw refuse('names a file that cannot be read');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw refuse('names a file that is not JSON');
  }
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!Array.isArray(parsed)) throw refuse('must hold a list of { contains, answers }');
  const entries = parsed.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.contains !== 'string' || !isRecord(entry.answers)) {
      throw refuse('must hold a list of { contains, answers }');
    }
    const answers = new Map<string, number>();
    for (const [priority, p] of Object.entries(entry.answers)) {
      if (typeof p !== 'number') throw refuse('answers must be numbers');
      answers.set(priority, p);
    }
    const delay = entry.delayMs ?? 0;
    if (typeof delay !== 'number' || !Number.isInteger(delay) || delay < 0 || delay > 5000) {
      throw refuse('delayMs must be an integer between 0 and 5000');
    }
    return { contains: entry.contains, answers, delay };
  });
  return {
    decide: async (request, signal) => {
      const entry = entries.find((e) => request.state.includes(e.contains));
      if (entry?.delay) await wait(entry.delay, undefined, { signal });
      const answers = Object.fromEntries(
        Object.entries(request.questions).map(([id, priority]) => [id, entry?.answers.get(priority) ?? 0]),
      );
      return { ok: true, answers, inputTokens: 0 };
    },
  };
}

/** A comma list's known values, trimmed; anything else is ignored. */
function knownValues<T extends string>(value: string | undefined, known: readonly T[]): ReadonlySet<T> {
  const values = (value ?? '').split(',').map((v) => v.trim());
  return new Set(known.filter((k) => values.includes(k)));
}

/**
 * `BRIEF_GMAIL_FIXTURE_COMPOSE` (complete-uat-ws08-compose-sending D8), read only while the Gmail fixture itself is on:
 * `check-fail` fails Check again's Sent-evidence read (emailComposeBindings).
 */
function gmailComposeOutcomes(env: NodeJS.ProcessEnv): ReadonlySet<GmailFixtureComposeOutcome> {
  const on = env.BRIEF_GMAIL_FIXTURE && env.BRIEF_GMAIL_FIXTURE !== '0';
  return on ? knownValues(env.BRIEF_GMAIL_FIXTURE_COMPOSE, ['check-fail']) : new Set();
}

/**
 * Where fixture mode finds the recorded pages of each provider app (add-browser-session-sources D10, D16): the
 * `browser/__fixtures__` folder of the source that reads that app, and the shared sign-in pages. Relative to the
 * checkout, as the dev wrapper runs there. A folder that does not exist yet answers 404.
 */
const BROWSER_FIXTURE_PAGES: Readonly<Record<BrowserProvider, Readonly<Record<string, string>>>> = {
  google: {
    signin: 'src/shared/node/browser-session/testing/pages/sign-in/google',
    mail: 'src/connectors/gmail/browser/__fixtures__',
    calendar: 'src/connectors/google-calendar/browser/__fixtures__',
    contacts: 'src/connectors/google-contacts/browser/__fixtures__',
    drive: 'src/connectors/google-drive/browser/__fixtures__',
  },
  microsoft: {
    signin: 'src/shared/node/browser-session/testing/pages/sign-in/microsoft',
    mail: 'src/connectors/outlook-mail/browser/__fixtures__',
    personalMail: 'src/connectors/outlook-mail/browser/__fixtures__',
  },
  slack: {
    signin: 'src/shared/node/browser-session/testing/pages/sign-in/slack',
    client: 'src/connectors/slack/browser/__fixtures__',
  },
  whatsapp: { web: 'src/connectors/whatsapp/browser/__fixtures__' },
  apple: { icloud: 'src/connectors/apple-mail/browser/__fixtures__' },
};

/** The Gmail web app's fixture mailbox address (add-browser-session-sources task 4.6). */
const BROWSER_GMAIL_FIXTURE_EMAIL = 'fixture-user@gmail.com';

/**
 * `BRIEF_GMAIL_FIXTURE_STATE=<absolute file>` (task 17.1), read only while the Gmail fixture itself is on: the fixture
 * Gmail mailboxes are kept in that file when made and after each change, and read from it at start, so a spec that restarts the app
 * finds Gmail as it left it, and can read the drafts and the send count after a quit. The sign-in is not kept: a new
 * start has no signed-in fixture session. Without the switch, each start has new mailboxes.
 */
export function gmailFixtureStatePath(env: NodeJS.ProcessEnv): string | null {
  const on = env.BRIEF_GMAIL_FIXTURE && env.BRIEF_GMAIL_FIXTURE !== '0';
  const path = env.BRIEF_GMAIL_FIXTURE_STATE;
  return on && path && isAbsolute(path) ? path : null;
}

/** The kept mailboxes of `gmailFixtureStatePath`, by address. A missing or unreadable file is no mailbox. */
function readGmailFixtureState(path: string | null): Record<string, GmailWebState> {
  if (!path || !existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { mailboxes?: Record<string, GmailWebState> };
    return parsed.mailboxes ?? {};
  } catch {
    return {};
  }
}
/** The providers whose fixture pages answer through the sign-in fixture and a fixture app in memory. */
const ROUTED_BROWSER_PROVIDERS: ReadonlySet<BrowserProvider> = new Set([
  'google',
  'microsoft',
  'slack',
  'whatsapp',
  // The iCloud app page and its session check (`setup`), through the sign-in fixture (task 12.3).
  'apple',
]);

async function startBrowserFixtures(
  cwd: string,
  gmailStatePath: string | null = null,
  /** `BRIEF_CONTACTS_FIXTURE=groups`: the fixture iCloud Contacts also holds 2 contact groups and their cards. */
  contactGroups = false,
  googleSignedIn = false,
): Promise<BrowserFixtures> {
  // Loaded on first use: the test Chromium module loads playwright-core, which main does not load at boot.
  const [
    { TEST_CHROMIUM_ARGS, testChromiumPath },
    { startFixturePageServer },
    { createSignInFixture },
    gmailWeb,
    { createCalendarWebFixture },
    { createContactsWebFixture },
    { createDriveWebFixture },
    { createOwaWebFixture },
    { createSlackWebFixture, addSlackConversation, addSlackEmoji },
    { createWhatsappWebFixture },
    { createMailWebFixture },
    { createIcloudContactsWebFixture },
    { createNotesWebFixture },
  ] = await Promise.all([
    import('../shared/node/browser-session/testing/chromium.js'),
    import('../shared/node/browser-session/testing/fixturePageServer.js'),
    import('../shared/node/browser-session/testing/signInFixture.js'),
    import('../connectors/gmail/browser/__fixtures__/gmailWeb.js'),
    import('../connectors/google-calendar/browser/__fixtures__/calendarWeb.js'),
    import('../connectors/google-contacts/browser/__fixtures__/contactsWeb.js'),
    import('../connectors/google-drive/browser/__fixtures__/driveWeb.js'),
    import('../connectors/outlook-mail/browser/__fixtures__/owaWeb.js'),
    import('../connectors/slack/browser/__fixtures__/slackWeb.js'),
    import('../connectors/whatsapp/browser/__fixtures__/whatsappWeb.js'),
    import('../connectors/apple-mail/browser/__fixtures__/mailWeb.js'),
    import('../connectors/apple-contacts/browser/__fixtures__/contactsWeb.js'),
    import('../connectors/apple-notes/browser/__fixtures__/notesWeb.js'),
  ]);
  const executablePath = testChromiumPath();
  // The test plays the user: it completes or ends a sign-in through `__briefBrowserFixture` in main.
  const signIn = createSignInFixture({ pagesDir: join(cwd, 'src/shared/node/browser-session/testing/pages/sign-in') });
  if (googleSignedIn) signIn.complete('google', { email: BROWSER_GMAIL_FIXTURE_EMAIL, name: 'Fixture User' });
  /** Google's signed-in accounts in its own order: the index is the `/u/<n>/` number (tasks 6.7, 6.8). */
  const googleAccounts = () =>
    signIn
      .identities('google')
      .flatMap((who) =>
        who.email ? [{ email: who.email.toLowerCase(), ...(who.name ? { name: who.name } : {}) }] : [],
      );
  // 1 fixture mailbox for each Google address: the default mailbox for the first fixture identity, the second mailbox
  // for any other.
  const mailboxes = new Map<string, ReturnType<typeof gmailWeb.createGmailWebFixture>>();
  const kept = readGmailFixtureState(gmailStatePath);
  /** Writes every mailbox to `BRIEF_GMAIL_FIXTURE_STATE`, whole, when the switch is on. */
  const keepGmail = (): void => {
    if (!gmailStatePath) return;
    const state = {
      mailboxes: { ...kept, ...Object.fromEntries([...mailboxes].map(([email, box]) => [email, box.snapshot()])) },
    };
    writeFileSync(`${gmailStatePath}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${gmailStatePath}.tmp`, gmailStatePath);
  };
  const mailbox = (email: string) => {
    let found = mailboxes.get(email);
    if (!found) {
      const state = kept[email];
      found = gmailWeb.createGmailWebFixture({
        email,
        ...(state
          ? { state }
          : email === BROWSER_GMAIL_FIXTURE_EMAIL
            ? {}
            : { messages: gmailWeb.secondGmailWebMailbox(email, Date.now()) }),
        identity: () => googleAccounts().find((who) => who.email === email),
      });
      mailboxes.set(email, found);
      // A new mailbox is kept at once: a restart before any change finds the same messages and dates.
      if (!state) keepGmail();
    }
    return found;
  };
  /** A change of the default mailbox through the fixture control; the result after the mailbox is kept. */
  const changeGmail = <T>(change: () => T): T => {
    const result = change();
    keepGmail();
    return result;
  };
  const gmail = mailbox(BROWSER_GMAIL_FIXTURE_EMAIL);
  /** The read delay of each slowed mailbox, by address, in milliseconds. */
  const gmailReadDelays = new Map<string, number>();
  const calendar = createCalendarWebFixture({ accounts: googleAccounts });
  const contacts = createContactsWebFixture({ accounts: googleAccounts });
  const drive = createDriveWebFixture({ accounts: googleAccounts });
  /**
   * The Outlook web app (add-browser-session-sources task 7.7): Microsoft's signed-in accounts through its account
   * switching, with the account that signed in last at the end, as the app page without `login_hint` opens it.
   */
  const microsoftAccounts = () => {
    const last = signIn.identity('microsoft');
    const all = signIn.identities('microsoft').filter((who) => who !== last);
    return [...all, ...(last ? [last] : [])].flatMap((who) =>
      who.email
        ? [
            {
              email: who.email.toLowerCase(),
              ...(who.tenant ? { tenant: who.tenant } : {}),
              ...(who.name ? { name: who.name } : {}),
            },
          ]
        : [],
    );
  };
  const outlook = createOwaWebFixture({ accounts: microsoftAccounts });
  /**
   * While set, the Outlook web app's service calls wait (only those of `action` when it is set), so a spec can catch an
   * import or a write while it runs.
   */
  let outlookGate: { promise: Promise<void>; release(): void; action: string | null } | null = null;
  /** The service calls that wait at the gate now. */
  let outlookWaiting = 0;
  const outlookHeld = (path: string): boolean =>
    !!outlookGate &&
    (outlookGate.action === null ||
      new URL(path, 'http://fixture.invalid').searchParams.get('action') === outlookGate.action);
  /**
   * The Slack web client (add-browser-session-sources task 8.8): every signed-in workspace of the one Slack site data,
   * as Slack's client holds several workspaces. The emoji host's origin is the fixture server's, known once it listens.
   */
  let slackEmojiOrigin = '';
  const slack = createSlackWebFixture({
    teams: () =>
      signIn.identities('slack').map((who) => ({
        team: who.team ?? 'T0001',
        user: who.user ?? 'U0001',
        ...(who.name ? { name: who.name } : {}),
      })),
    emojiOrigin: () => slackEmojiOrigin,
  });
  /**
   * WhatsApp Web (add-browser-session-sources task 9.7): the number that paired through the sign-in fixture. Until a
   * number pairs, the sign-in fixture shows WhatsApp's pairing code on the app's own origin.
   */
  const whatsapp = createWhatsappWebFixture({ number: () => signIn.identity('whatsapp')?.number ?? null });
  /**
   * The iCloud services of the 1 Apple Account (add-browser-session-sources groups 10 and 11): Mail, Contacts and Notes
   * on the app's own fixture host, which the fixture session check lists. Apple Calendar has no fixture (D10). All values
   * are invented.
   */
  const icloudMail = createMailWebFixture();
  const icloudContacts = createIcloudContactsWebFixture();
  const icloudNotes = createNotesWebFixture();
  {
    const now = Date.now();
    const day = 86_400_000;
    icloudMail.add({
      folder: 'INBOX',
      subject: 'Fixture unread note',
      from: 'Dee Work <dee@example.com>',
      to: ['fixture-user@icloud.com'],
      receivedAt: now - day,
      text: 'Hello from the fixture.',
      html: '<p>Hello from the fixture.</p>',
    });
    icloudMail.add({
      folder: 'INBOX',
      subject: 'Fixture read note',
      from: 'eve@example.com',
      to: ['fixture-user@icloud.com'],
      receivedAt: now - 2 * day,
      text: 'A read message.',
      seen: true,
      attachment: { name: 'fixture.txt', type: 'text/plain', bytes: Buffer.from('A fixture file.\n') },
    });
    icloudMail.add({
      folder: 'Sent Messages',
      subject: 'Fixture sent note',
      from: 'fixture-user@icloud.com',
      to: ['dee@example.com'],
      receivedAt: now - 3 * day,
      text: 'A sent message.',
      seen: true,
    });
    icloudContacts.put({
      contactId: 'fixture-card-1',
      firstName: 'Dee',
      lastName: 'Work',
      emailAddresses: [{ field: 'dee@example.com', label: 'WORK' }],
    });
    icloudContacts.put({
      contactId: 'fixture-card-2',
      firstName: 'Eve',
      lastName: 'Home',
      phones: [{ field: '+1 555 0100', label: 'MOBILE' }],
    });
    // The `groups` book (the removed local fixture's, complete-uat-ws04 D7): "UAT Family" (Sam and Jo Park) and
    // "UAT Work" (Anna and a member id that matches no card), with Alice Chen outside both.
    if (contactGroups) {
      icloudContacts.put({ contactId: 'FIXTURE-ANNA', firstName: 'Anna', lastName: 'Lopez', companyName: 'Acme Corp' });
      icloudContacts.put({
        contactId: 'FIXTURE-ALICE',
        firstName: 'Alice',
        lastName: 'Chen',
        emailAddresses: [{ field: 'alice@example.com', label: 'HOME' }],
      });
      icloudContacts.put({
        contactId: 'FIXTURE-SAM',
        firstName: 'Sam',
        lastName: 'Park',
        phones: [{ field: '+1 (617) 555-0100', label: 'HOME' }],
      });
      icloudContacts.put({
        contactId: 'FIXTURE-JO',
        firstName: 'Jo',
        lastName: 'Park',
        phones: [{ field: '+1 617-555-0100', label: 'HOME' }],
      });
      icloudContacts.putGroup({
        groupId: 'FIXTURE-GROUP-FAMILY',
        name: 'UAT Family',
        contactIds: ['FIXTURE-SAM', 'FIXTURE-JO'],
      });
      icloudContacts.putGroup({
        groupId: 'FIXTURE-GROUP-WORK',
        name: 'UAT Work',
        contactIds: ['FIXTURE-ANNA', 'FIXTURE-NO-CARD'],
      });
    }
    icloudNotes.folder('fixture-folder', 'Projects');
    icloudNotes.note({
      key: 'fixture-note-1',
      title: 'Fixture note',
      text: 'A fixture note body.',
      folder: 'fixture-folder',
      modifiedAt: now - day,
    });
  }
  /**
   * Gmail with several signed-in accounts: `/` and `/mail/u/?authuser=<address>` send the visitor to that account's
   * `/mail/u/<n>/` (without `authuser`, to the account that signed in last), and each `/mail/u/<n>/` and
   * `/sync/u/<n>/` request goes to the mailbox of the n-th account.
   */
  const gmailRoute: FixtureRoute = async (request) => {
    const url = new URL(request.path, 'http://fixture.invalid');
    const accounts = googleAccounts();
    const toSignIn = {
      status: 302,
      headers: { location: `http://${String(request.headers.host ?? '').replace(/^[^.]+\./, 'signin.')}/signin` },
      body: '',
    };
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/mail/u/')) {
      const wanted = url.searchParams.get('authuser')?.trim().toLowerCase();
      const last = signIn.identity('google')?.email?.toLowerCase();
      const index = accounts.findIndex((who) => who.email === (wanted ?? last));
      return index < 0 ? toSignIn : { status: 302, headers: { location: `/mail/u/${index}/` }, body: '' };
    }
    const at = /^\/(?:mail|sync)\/u\/(\d+)\//.exec(url.pathname);
    const who = at ? accounts[Number(at[1])] : undefined;
    if (!who) return url.pathname.startsWith('/sync/') ? { status: 401, body: '' } : toSignIn;
    // A slowed mailbox (`gmail.setReadDelay`) answers each read after its delay.
    const delay = gmailReadDelays.get(who.email) ?? 0;
    if (delay > 0 && gmailWeb.isGmailReadCall(request.method, request.path))
      await new Promise((resolve) => setTimeout(resolve, delay));
    const reply = await mailbox(who.email).route(request);
    // Only a state-changing sync call changes the mailbox.
    if (request.method === 'POST' && /^\/sync\/u\/\d+\/i\/s$/.test(url.pathname)) keepGmail();
    return reply;
  };
  const server = await startFixturePageServer(
    (provider, app) =>
      join(cwd, BROWSER_FIXTURE_PAGES[provider][app] ?? join('src', 'missing-fixture-pages', provider, app)),
    {
      route: async (request) => {
        if (!request.provider || !ROUTED_BROWSER_PROVIDERS.has(request.provider)) return undefined;
        if (request.provider === 'slack') return (await slack.route(request)) ?? signIn.route(request);
        if (request.provider === 'whatsapp') return (await whatsapp.route(request)) ?? signIn.route(request);
        if (request.provider === 'google' && request.app === 'mail') return gmailRoute(request);
        if (request.provider === 'google' && request.app === 'calendar') return calendar.route(request);
        // The Google APIs hosts: the Calendar and Drive apps' own services and the APIs host that takes their session
        // headers.
        if (
          request.provider === 'google' &&
          (request.app === 'calendarApi' || request.app === 'driveApi' || request.app === 'api')
        )
          return (await calendar.route(request)) ?? (await drive.route(request)) ?? signIn.route(request);
        if (request.provider === 'google' && request.app === 'contacts') return contacts.route(request);
        // The Drive app, and the Docs and download hosts of its browser downloads.
        if (
          request.provider === 'google' &&
          (request.app === 'drive' || request.app === 'docs' || request.app === 'driveDownload')
        )
          return drive.route(request);
        if (request.provider === 'microsoft' && request.app === 'teams' && request.method === 'GET')
          return teamsPageFixture(microsoftAccounts());
        if (request.provider === 'microsoft' && request.app === 'mail') {
          while (outlookGate && request.method === 'POST' && outlookHeld(request.path)) {
            outlookWaiting += 1;
            await outlookGate.promise.finally(() => (outlookWaiting -= 1));
          }
          return outlook.route(request);
        }
        if (request.provider === 'apple' && request.app === 'icloud')
          return (
            (await icloudMail.route(request)) ??
            (await icloudContacts.route(request)) ??
            (await icloudNotes.route(request)) ??
            signIn.route(request)
          );
        return signIn.route(request);
      },
    },
  );
  slackEmojiOrigin = server.origins('slack').app.emoji ?? '';
  (globalThis as { __briefBrowserFixture?: unknown }).__briefBrowserFixture = {
    complete: signIn.complete,
    signOut: signIn.signOut,
    identities: (provider: BrowserProvider) => signIn.identities(provider),
    signInPagesServed: signIn.signInPagesServed,
    typed: signIn.typed,
    requests: () => server.requests(),
    origins: (provider: BrowserProvider) => server.origins(provider),
    /**
     * A new message in the mailbox of `email`: by default the second mailbox's form (from Dee, to the account, the
     * subject as its text, in its own thread, now). `from`, `to`, `cc`, `text`, `threadId`, `labelIds` and `minutesAgo`
     * change that (task 17.1: a thread with several recipients and a Cc).
     */
    addGmailMessage: (email: string, o: AddedGmailMessage) => {
      // `html`, `snippet` and `files` (task 17.1): designed emails, formatted bodies and attachments.
      mailbox(email.toLowerCase()).add(gmailWeb.addedGmailMessage(email, o, Date.now()));
      keepGmail();
    },
    /** The fixture Outlook web app (task 7.7). */
    outlook: {
      calls: outlook.calls,
      actionsOf: outlook.actionsOf,
      writes: outlook.writes,
      sendCalls: outlook.sendCalls,
      sent: (email: string) => outlook.sent(email).map((m) => ({ id: m.id, subject: m.subject, to: m.toRecipients })),
      stateChanges: outlook.stateChanges,
      flagOf: (email: string, id: string) => outlook.message(email, id)?.flag.flagStatus ?? null,
      isRead: (email: string, id: string) => outlook.message(email, id)?.isRead ?? null,
      setMalformed: outlook.setMalformed,
      add: outlook.add,
      setFlagOutcome: outlook.setFlagOutcome,
      /** False: a later send goes through, and its Sent message never shows (task 17.3). */
      setSentVisible: (visible: boolean) => outlook.setSentVisible(visible),
      /** An external flag change at Outlook: the next full walk of the message's folder reads it. */
      setFlag: (email: string, id: string, status: 'flagged' | 'notFlagged' | 'complete') => {
        const m = outlook.message(email, id);
        if (!m) return false;
        m.flag = { flagStatus: status };
        m.changeKey = `${m.changeKey}+`;
        return true;
      },
      hold: (action?: string) => {
        if (outlookGate) return;
        let release = (): void => {};
        const promise = new Promise<void>((resolve) => (release = resolve));
        outlookGate = { promise, release, action: action ?? null };
      },
      /** How many service calls wait at the hold now. */
      held: () => outlookWaiting,
      release: () => {
        const held = outlookGate;
        outlookGate = null;
        held?.release();
      },
    },
    /** The fixture iCloud services (groups 10 and 11). */
    icloud: {
      mail: {
        add: icloudMail.add,
        unseen: icloudMail.unseen,
        writes: icloudMail.writes,
        messages: (folder: string) =>
          icloudMail.messages(folder).map((m) => ({ uid: m.uid, subject: m.subject, seen: m.seen === true })),
        /** Gives 1 message a fault, as `MailWebFixture.setMessageFault`; null heals it. */
        setMessageFault: icloudMail.setMessageFault,
      },
      contacts: {
        put: icloudContacts.put,
        remove: icloudContacts.remove,
        putGroup: icloudContacts.putGroup,
        removeGroup: icloudContacts.removeGroup,
      },
      notes: { note: icloudNotes.note, remove: icloudNotes.remove },
    },
    /** The fixture Slack web client (task 8.8). */
    slack: {
      calls: slack.calls,
      methodsOf: slack.methodsOf,
      apiCalls: slack.apiCalls,
      stateChanges: slack.stateChanges,
      posts: slack.posts,
      reactions: slack.reactions,
      add: slack.add,
      setPostOutcome: slack.setPostOutcome,
      /** A conversation with its messages, users and followed threads, in the workspace `team` (task 17.5). */
      addConversation: (team: string, added: AddedSlackConversation) =>
        addSlackConversation(slack.workspace(team), added),
      /** A custom emoji of the workspace `team`: an image on the emoji host (`png`, animated `gif`) or an alias. */
      addEmoji: (team: string, name: string, value: 'png' | 'gif' | { alias: string }) =>
        addSlackEmoji(slack.workspace(team), slackEmojiOrigin, name, value),
    },
    /** The fixture WhatsApp Web (task 9.7). */
    whatsapp: {
      opened: () => [...whatsapp.opened()],
      sends: whatsapp.sends,
      reactions: whatsapp.reactions,
      ownReactions: (chat: string, id: string) =>
        (whatsapp.chat(chat).messages.find((m) => m.id === id)?.reactions ?? [])
          .filter((r) => r.from === 'me')
          .map((r) => r.emoji),
      add: whatsapp.add,
      /** The fixture account's chats: the check runner's write test adds the own "message yourself" chat. */
      chats: whatsapp.chats,
      nextWrite: whatsapp.nextWrite,
      failNextUpload: whatsapp.failNextUpload,
      revoke: whatsapp.revoke,
      acknowledge: whatsapp.acknowledge,
      addChat: whatsapp.addChat,
      /** The user mutes (Unix seconds, -1 for always) or unmutes (0) a chat, and stars or unstars a message. */
      mute: whatsapp.mute,
      star: whatsapp.star,
      /** While on, each media download waits without an answer (task 17.8). */
      holdMedia: (on: boolean) => whatsapp.holdMedia(on),
    },
    gmail: {
      labels: gmail.labels,
      stateChanges: gmail.stateChanges,
      calls: gmail.calls,
      writes: gmail.writes,
      drafts: gmail.drafts,
      sendCalls: gmail.sendCalls,
      sent: () => gmail.sent().map((m) => ({ id: m.id, threadId: m.threadId, labelIds: m.labelIds, raw: m.raw })),
      // Task 17.1: what the earlier gog fake did for the Gmail specs, in the Gmail web app.
      labelChanges: gmail.labelChanges,
      changeLabels: (id: string, add: string[], remove: string[]) =>
        changeGmail(() => gmail.changeLabels(id, add, remove)),
      /** Every later data call answers `status` (Gmail out of reach), until null. */
      setFailure: (status: number | null) => gmail.setFailure(status),
      /**
       * Gives 1 message of the fixture user's mailbox a fault, as `GmailWebFixture.setMessageFault`; null heals it
       * (make-source-imports-resilient 18.2: the import sets the message aside).
       */
      setMessageFault: (id: string, fault: Parameters<typeof gmail.setMessageFault>[1]) =>
        gmail.setMessageFault(id, fault),
      /** The next label change answers as done and changes nothing: the write is never confirmed. */
      ignoreNextLabelChange: () => gmail.ignoreNextLabelChange(),
      addDraft: (input: Parameters<typeof gmail.addDraft>[0]) => changeGmail(() => gmail.addDraft(input)),
      reviseDraft: (draftId: string, change: { text: string; html?: string }) =>
        changeGmail(() => gmail.reviseDraft(draftId, change)),
      removeDraft: (draftId: string) => changeGmail(() => gmail.removeDraft(draftId)),
      /** A message of the fixture user's mailbox disappears (`all`: from the list too), as `GmailWebFixture.hide`. */
      hide: (id: string, how: 'raw' | 'all') => changeGmail(() => gmail.hide(id, how)),
      /** Each later read of the mailbox of `email` (list, detail, raw message) waits `ms` first; 0 ends it. */
      setReadDelay: (email: string, ms: number) => void gmailReadDelays.set(email.toLowerCase(), Math.max(0, ms)),
      /** What the later sends of the compose form do (`GmailWebSendOutcome`); a relaunch starts at `ok`. */
      setSendOutcome: (outcome: 'ok' | 'lost' | 'held') => gmail.setSendOutcome(outcome),
      /** The Sent messages of the `held` sends appear; returns how many. */
      releaseHeldSends: () => changeGmail(() => gmail.releaseHeldSends()),
      /** Every later draft save of the compose form is refused; a relaunch saves again. */
      failNextSave: () => gmail.failNextSave(),
    },
  };
  return {
    executablePath,
    extraArgs: TEST_CHROMIUM_ARGS,
    origins: (provider) => server.origins(provider),
    close: () => server.close(),
  };
}

/** The fixtures, reading their switches from `env` each time they are asked. */
export function createDevFixtures(env: NodeJS.ProcessEnv = process.env): DevFixtures {
  let browserFixtures: Promise<BrowserFixtures> | null = null;
  return {
    teamsHistory: (profile) =>
      env.BRIEF_TEAMS_FIXTURE === profile && env.BRIEF_OUTLOOK_MAIL_FIXTURE === '1' && isAbsolute(profile)
        ? teamsHistoryFixture
        : undefined,
    teamsActions: (profile) =>
      env.BRIEF_TEAMS_FIXTURE === profile && isAbsolute(profile) && profile.length > 1 ? teamsFixture() : undefined,
    gmailComposeOutcomes: () => gmailComposeOutcomes(env),
    messagesLauncher: (userData, kind) =>
      env.BRIEF_IMESSAGE_FIXTURE === '1'
        ? async () => {
            // Kind and time only: never a recipient, draft or record.
            appendFileSync(
              join(userData, 'fixture-messages-handoffs.jsonl'),
              JSON.stringify({ kind, at: Date.now() }) + '\n',
              { mode: 0o600 },
            );
          }
        : undefined,
    priorityMatchFixture: (profileRoot) => {
      const path = env.BRIEF_PRIORITY_MATCH_FIXTURE;
      return path ? priorityMatchFixture(path, profileRoot) : null;
    },
    priorityRowSummaryFixture: (profileRoot) => {
      const variable = 'BRIEF_PRIORITY_ROW_SUMMARY_FIXTURE';
      const path = env[variable];
      if (!path) return null;
      const real = priorityFixturePath(path, profileRoot, variable);
      const data: unknown = JSON.parse(readFileSync(real, 'utf8'));
      if (
        !data ||
        typeof data !== 'object' ||
        !('summaries' in data) ||
        !data.summaries ||
        typeof data.summaries !== 'object'
      )
        throw new Error(`${variable} requires summaries`);
      const entries = Object.entries(data.summaries);
      const delayMs = 'delayMs' in data ? data.delayMs : 0;
      if (typeof delayMs !== 'number' || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 30_000)
        throw new Error(`${variable} requires a bounded delay`);
      return async (bodies, signal) => {
        const marker = real + '.calls';
        if (existsSync(marker)) priorityFixturePath(marker, profileRoot, variable);
        appendFileSync(marker, JSON.stringify({ size: bodies.length }) + '\n');
        await wait(delayMs, undefined, { signal });
        const results = new Map<number, RowSummaryWording>();
        for (const [i, body] of bodies.entries()) {
          const match = entries.find(([substring]) => body.includes(substring));
          if (match && typeof match[1] === 'string') results.set(i, { summary: match[1] });
        }
        return results;
      };
    },
    browserFixtures: () => {
      browserFixtures ??= startBrowserFixtures(
        process.cwd(),
        gmailFixtureStatePath(env),
        env.BRIEF_CONTACTS_FIXTURE === 'groups',
        env.BRIEF_GMAIL_FIXTURE === 'signed-in',
      ).catch((error: unknown) => {
        browserFixtures = null;
        throw error;
      });
      return browserFixtures;
    },
    obsidianVault: () => {
      const v = env.BRIEF_OBSIDIAN_FIXTURE;
      if (!v || v === '0') return null;
      // The dev wrapper chdirs into the checkout, so the seed resolves there.
      if (v === '1') return join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');
      return isAbsolute(v) ? v : null;
    },
  };
}
