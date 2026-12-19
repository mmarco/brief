import { describe, expect, it } from 'vitest';
import { createSpecIndex, selectE2e, type DiffText, type SpecIndex } from '../scripts/select-e2e.mjs';

const APP = `
<Route path="/inbox" element={<InboxPage />} />
<Route path="/ask" element={<AskPage />} />
<Route path="/settings" element={<SettingsPage />} />
`;

function index(entries: Record<string, string>): SpecIndex {
  return {
    specs: Object.entries({ 'e2e/qa-quick.spec.ts': '', ...entries }).map(([path, content]) => ({ path, content })),
    appSource: APP,
  };
}

function select(files: string[], entries: Record<string, string>, diffs: DiffText = {}) {
  return selectE2e(files, diffs, index(entries));
}

describe('targeted e2e selection', () => {
  it('follows nested fixture helpers after a scenario is split into its own file', () => {
    const specIndex: SpecIndex = {
      ...index({ 'e2e/whatsapp-sending-text.spec.ts': "import { setup } from './helpers/whatsappSending';" }),
      helpers: {
        'e2e/helpers/whatsappSending.ts':
          "import { owned } from './profileOwnership'; const flag = 'BRIEF_WHATSAPP_FIXTURE';",
        'e2e/helpers/profileOwnership.ts': "import { setup } from './whatsappSending';",
      },
    };
    const helperChange = selectE2e(['e2e/helpers/profileOwnership.ts'], {}, specIndex);
    expect(helperChange.specs).toEqual(['e2e/qa-quick.spec.ts', 'e2e/whatsapp-sending-text.spec.ts']);
    const sourceChange = selectE2e(['src/connectors/whatsapp/driver.ts'], {}, specIndex);
    expect(sourceChange.specs).toEqual(['e2e/qa-quick.spec.ts', 'e2e/whatsapp-sending-text.spec.ts']);
  });

  it('runs the full fixture selection when execution policy changes', () => {
    for (const file of ['playwright.parallel.config.ts', 'scripts/e2e-execution.mjs', 'scripts/run-e2e-targeted.mjs']) {
      const result = select([file], { 'e2e/a.spec.ts': '', 'e2e/b.spec.ts': '' });
      expect(result.full, file).toBe(true);
      expect(result.specs).toEqual(['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/qa-quick.spec.ts']);
    }
  });

  it('always includes qa-quick and excludes real-project specs', () => {
    const result = select([], {
      'e2e/ordinary.spec.ts': '',
      'e2e/qa-real-llm.spec.ts': 'BRIEF_GMAIL_FIXTURE',
      'e2e/manuscript-acceptance.spec.ts': '',
      'e2e/sqlite-consumer-real-calendar.spec.ts': '',
    });
    expect(result.specs).toEqual(['e2e/qa-quick.spec.ts']);
  });

  // compact-inbox-density-and-controls 8.1: a changed reference capture is never a gate selection.
  it('excludes opt-in reference captures, also when they change', () => {
    const result = select(['e2e/inbox-density-references.spec.ts'], {
      'e2e/inbox-density-references.spec.ts': 'BRIEF_GMAIL_FIXTURE',
    });
    expect(result.specs).toEqual(['e2e/qa-quick.spec.ts']);
  });

  // add-personal-test-profiles task 1.3: a changed personal or live spec is never a gate selection.
  it('excludes the opt-in personal and live specs, also when they change', () => {
    const result = select(['e2e/personal-smoke.spec.ts', 'e2e/live-send.spec.ts'], {
      'e2e/personal-smoke.spec.ts': '',
      'e2e/live-send.spec.ts': '',
    });
    expect(result.specs).toEqual(['e2e/qa-quick.spec.ts']);
  });

  it('selects a changed spec and specs importing a changed helper', () => {
    const result = select(['e2e/direct.spec.ts', 'e2e/helpers/launch.ts'], {
      'e2e/direct.spec.ts': '',
      'e2e/importer.spec.ts': "import { launch } from './helpers/launch';",
      'e2e/unrelated.spec.ts': '',
    });
    expect(result.specs).toEqual(['e2e/direct.spec.ts', 'e2e/importer.spec.ts', 'e2e/qa-quick.spec.ts']);
  });

  it('selects basename, touched export, and changed IPC request callers', () => {
    const file = 'src/main/ipc/inboxFeed.ts';
    const result = select(
      [file],
      {
        'e2e/basename.spec.ts': 'inboxFeed',
        'e2e/export.spec.ts': 'listInboxFeed()',
        'e2e/ipc.spec.ts': 'window.brief.refreshInbox(); brief().refreshInbox()',
        'e2e/other.spec.ts': 'window.brief.other()',
      },
      {
        [file]: {
          content: 'export function listInboxFeed() { return true; }',
          patch:
            '@@ -1 +1 @@\n-export function listInboxFeed() { return false; }\n+export function listInboxFeed() { return true; }\n+const channel = REQUEST_CHANNELS.refreshInbox;\n+const name = "brief:refreshInbox";',
        },
      },
    );
    expect(result.specs).toEqual([
      'e2e/basename.spec.ts',
      'e2e/export.spec.ts',
      'e2e/ipc.spec.ts',
      'e2e/qa-quick.spec.ts',
    ]);
  });

  it('attributes a body-only edit to its exported function', () => {
    const file = 'src/db/records.ts';
    const result = select(
      [file],
      { 'e2e/caller.spec.ts': 'listRecords()', 'e2e/other.spec.ts': 'countRecords()' },
      {
        [file]: {
          content: 'export function listRecords() {\n  return 2;\n}\nexport function countRecords() {\n  return 1;\n}',
          patch: '@@ -2 +2 @@\n-  return 1;\n+  return 2;',
        },
      },
    );
    expect(result.specs).toContain('e2e/caller.spec.ts');
    expect(result.specs).not.toContain('e2e/other.spec.ts');
  });

  it.each([
    ['src/connectors/gmail/client.ts', 'BRIEF_GMAIL_FIXTURE'],
    ['src/main/sources/imessage/connect.ts', 'BRIEF_IMESSAGE_FIXTURE'],
    ['src/main/appleMailSourceDriver.ts', 'BRIEF_APPLE_MAIL_FIXTURE'],
    ['src/db/apple/appleNotesRecords.ts', 'BRIEF_APPLE_NOTES_FIXTURE'],
    ['src/connectors/apple-contacts/native.ts', 'BRIEF_CONTACTS_FIXTURE'],
    ['src/db/whatsapp/whatsappMessages.ts', 'BRIEF_WHATSAPP_FIXTURE'],
    ['src/main/sources/obsidian/index.ts', 'BRIEF_OBSIDIAN_FIXTURE'],
    ['src/main/slackSourceDriver.ts', 'BRIEF_SLACK_FIXTURE'],
  ])('maps %s to %s specs', (file, flag) => {
    const result = select([file], { 'e2e/fixture.spec.ts': flag });
    expect(result.specs).toContain('e2e/fixture.spec.ts');
    expect(result.reasons['e2e/fixture.spec.ts']).toContain(`uses ${flag}: ${file}`);
  });

  it('selects specs visiting routes mapped from App for pages and component areas', () => {
    const specs = {
      'e2e/inbox.spec.ts': "location.hash = '/inbox?source=gmail'",
      'e2e/ask.spec.ts': "location.hash = '#/ask'",
      'e2e/other.spec.ts': "location.hash = '/settings'",
    };
    expect(select(['src/renderer/src/pages/InboxPage.tsx'], specs).specs).toContain('e2e/inbox.spec.ts');
    expect(select(['src/renderer/src/components/ask/Answer.tsx'], specs).specs).toContain('e2e/ask.spec.ts');
    expect(select(['src/renderer/src/components/ask/Answer.tsx'], specs).specs).not.toContain('e2e/other.spec.ts');
  });

  // add-inbox-priorities D10: Priorities is the home page, reached by the catch-all route, so App names no route for it.
  it('selects specs visiting the home route for a Priorities page or Priorities component change', () => {
    const specs = {
      'e2e/home.spec.ts': "location.hash = '#/'",
      'e2e/inbox.spec.ts': "location.hash = '/inbox?source=gmail'",
    };
    for (const file of [
      'src/renderer/src/pages/PrioritiesPage.tsx',
      'src/renderer/src/components/priorities/PriorityQuadrant.tsx',
    ]) {
      const result = select([file], specs);
      expect(result.specs, file).toEqual(['e2e/home.spec.ts', 'e2e/qa-quick.spec.ts']);
      expect(result.reasons['e2e/home.spec.ts'], file).toContain(`visits /: ${file}`);
    }
  });

  it('selects specs visiting any routed page for a sidebar change, since the Inbox filters are on every page', () => {
    const specs = {
      'e2e/inbox.spec.ts': "location.hash = '/inbox?source=gmail'",
      'e2e/settings.spec.ts': "location.hash = '/settings'",
      'e2e/unrouted.spec.ts': 'window.brief.other()',
    };
    const result = select(['src/renderer/src/components/sidebar/InboxNav.tsx'], specs);
    expect(result.specs).toEqual(['e2e/inbox.spec.ts', 'e2e/qa-quick.spec.ts', 'e2e/settings.spec.ts']);
    expect(result.reasons['e2e/settings.spec.ts']).toContain(
      'visits /settings: src/renderer/src/components/sidebar/InboxNav.tsx',
    );
  });

  it.each([
    'src/shared/web/ipc/contract.ts',
    'src/main/ipc/registry.ts',
    'src/main/ipc/compose.ts',
    'src/main/workers/reader-protocol.ts',
    'src/main/index.ts',
    'src/db/index.ts',
    'src/db/migrations/069_next.sql',
    'src/preload/index.ts',
    'package.json',
    'playwright.config.ts',
    'electron.vite.config.ts',
  ])('selects the entire gate suite for shared hub %s', (file) => {
    const result = select([file], { 'e2e/gate.spec.ts': '', 'e2e/qa-real-llm.spec.ts': '' });
    expect(result.full).toBe(true);
    expect(result.specs).toEqual(['e2e/gate.spec.ts', 'e2e/qa-quick.spec.ts']);
  });

  it('finds an existing gate spec for every source fixture flag', () => {
    const actual = createSpecIndex();
    for (const flag of [
      'BRIEF_GMAIL_FIXTURE',
      'BRIEF_IMESSAGE_FIXTURE',
      'BRIEF_APPLE_MAIL_FIXTURE',
      'BRIEF_APPLE_NOTES_FIXTURE',
      'BRIEF_CONTACTS_FIXTURE',
      'BRIEF_WHATSAPP_FIXTURE',
      'BRIEF_OBSIDIAN_FIXTURE',
      'BRIEF_SLACK_FIXTURE',
    ]) {
      expect(
        actual.specs.some(
          (spec) =>
            !/(?:^|\/)(?:qa-real-|manuscript-|sqlite-consumer-real-)/.test(spec.path) && spec.content.includes(flag),
        ),
        flag,
      ).toBe(true);
    }
  });
});
