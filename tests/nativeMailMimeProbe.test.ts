import { matchesNativeProbeSender, nativeMailProbeIdentity } from '../scripts/native-mail-probe-identity';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import {
  buildNativeMimeSample,
  parseNativeMimeProbeArgs,
  fixedNativeProbe,
  buildNativeRedirectAppleScriptArgs,
} from '../scripts/probe-native-mail-mime';
import { inspectSavedMailSource } from '../src/connectors/apple-mail/mail-mime-proof';

it('builds recipient-free standard MIME with the complete authored structure and exact file bytes', async () => {
  const sample = buildNativeMimeSample('BRIEF-OWNED-12345678-1234-1234-1234-123456789abc', 'qa@example.test');
  const directory = await mkdtemp(join(tmpdir(), 'brief-native-mime-unit-'));
  try {
    await writeFile(
      join(directory, 'owned.emlx'),
      Buffer.concat([Buffer.from(`${sample.mime.length}\n`), sample.mime]),
    );
    const actual = await inspectSavedMailSource(directory, 'owned.emlx', new AbortController().signal);
    expect(actual.kind).toBe('verified');
    if (actual.kind !== 'verified') throw new Error('missing-proof');
    expect(actual.body).toBe(sample.html);
    expect(actual.headers.some((h) => ['to', 'cc', 'bcc'].includes(h.name.toLowerCase()))).toBe(false);
    expect(actual.headers.find((h) => h.name.toLowerCase() === 'message-id')?.value).toBe(sample.rfcMessageId);
    expect(actual.attachments).toMatchObject([
      {
        name: sample.attachmentName,
        size: sample.attachment.length,
        sha256: createHash('sha256').update(sample.attachment).digest('hex'),
      },
    ]);
    expect(sample.html).toContain('<blockquote');
    expect(sample.html).toContain('<pre');
    expect(sample.html).toContain('<th>');
    expect(sample.html).toContain('<hr>');
    expect(sample.html).toContain('café 🦊');
    expect(sample.mime.toString()).not.toMatch(/X-Apple-|X-Unsent|Bcc:/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('refuses malformed ownership nonces or header injection before constructing any sample', () => {
  for (const marker of [
    '',
    'BRIEF-OWNED-arbitrary',
    'BRIEF-OWNED-12345678-1234-1234-1234-123456789abc\r\nTo:other@example.test',
  ])
    expect(() => buildNativeMimeSample(marker, 'qa@example.test')).toThrow();
  for (const from of ['qa@example.test\r\nTo:other@example.test', 'QA <qa@example.test>', ''])
    expect(() => buildNativeMimeSample('BRIEF-OWNED-12345678-1234-1234-1234-123456789abc', from)).toThrow();
});

it('requires explicit preparation or one owned import/open action, never send or arbitrary scripts', () => {
  expect(parseNativeMimeProbeArgs(['--prepare-only'])).toEqual({ kind: 'prepare' });
  expect(parseNativeMimeProbeArgs(['--duplicate-owned-outgoing', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'duplicate',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--construct-owned-mime-as', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'construct-as',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--construct-owned-mime', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'construct',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--clean-empty-import-by-name', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'clean-empty-import-by-name',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--inspect-native-objects', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'objects',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--clean-empty-import', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'clean-empty-import',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--move-owned-import', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'move',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--open-owned-stored', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'open-stored',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--inspect-owned-import', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'inspect',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--open-owned-eml', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'open',
    path: '/owned/manifest.json',
  });
  expect(parseNativeMimeProbeArgs(['--import-owned-mbox', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'import',
    path: '/owned/manifest.json',
  });
  for (const args of [
    [],
    ['--send'],
    ['--prepare-only', '--send'],
    ['--open-owned-eml'],
    ['--open-owned-eml', '--manifest', 'relative'],
    ['--import-owned-mbox', '--manifest', '/owned/manifest.json', '--open-owned-eml'],
  ])
    expect(() => parseNativeMimeProbeArgs(args)).toThrow();
});

it('accepts only an explicit manifest-bound redirect probe', () => {
  expect(parseNativeMimeProbeArgs(['--redirect-owned-import', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'redirect',
    path: '/owned/manifest.json',
  });
  expect(() => parseNativeMimeProbeArgs(['--redirect-owned-import', '--manifest', 'relative'])).toThrow();
  expect(() =>
    parseNativeMimeProbeArgs(['--redirect-owned-import', '--manifest', '/owned/manifest.json', '--send']),
  ).toThrow();
});

const redirectAsCommand = {
  nativeAccountId: 'ACCOUNT',
  from: 'qa@example.test',
  marker: 'BRIEF-OWNED-12345678-1234-1234-1234-123456789abc',
  beforeOutgoingIds: ['900'],
  current: {
    accountKey: 'ACCOUNT',
    mailboxId: 'imap://ACCOUNT/Deleted%20Messages',
    messageId: '12',
    source: 'MIME BRIEF-OWNED-12345678-1234-1234-1234-123456789abc\r\n" & error "data only',
  },
};

it('binds the AppleScript comparison to an explicit action and carries MIME as data arguments', () => {
  expect(parseNativeMimeProbeArgs(['--redirect-owned-trash-as', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'redirect-as',
    path: '/owned/manifest.json',
  });
  expect(buildNativeRedirectAppleScriptArgs(redirectAsCommand)).toEqual([
    'ACCOUNT',
    'qa@example.test',
    '12',
    redirectAsCommand.current.source,
    'BRIEF-OWNED-12345678-1234-1234-1234-123456789abc',
    '1',
    '900',
  ]);
});

it('requires a separate explicit action for the public forward comparison', () => {
  expect(parseNativeMimeProbeArgs(['--forward-owned-trash-as', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'forward-as',
    path: '/owned/manifest.json',
  });
  expect(() =>
    parseNativeMimeProbeArgs(['--forward-owned-trash-as', '--manifest', '/owned/manifest.json', '--send']),
  ).toThrow();
});

it('requires explicit authorization for the bounded settled-window forward observation', () => {
  expect(parseNativeMimeProbeArgs(['--forward-owned-trash-settled-as', '--manifest', '/owned/manifest.json'])).toEqual({
    kind: 'forward-settled-as',
    path: '/owned/manifest.json',
  });
});

it.each([
  { current: { ...redirectAsCommand.current, accountKey: 'OTHER' } },
  { current: { ...redirectAsCommand.current, mailboxId: 'imap://ACCOUNT/Drafts' } },
  { current: { ...redirectAsCommand.current, messageId: '12 & error "bad"' } },
  { current: { ...redirectAsCommand.current, source: 'unowned' } },
  { beforeOutgoingIds: ['900', '900'] },
  { beforeOutgoingIds: ['not-an-id'] },
  { beforeOutgoingIds: Array.from({ length: 513 }, (_, i) => String(i)) },
])('rejects an unbound AppleScript comparison before constructing a native invocation: %j', (change) => {
  expect(() => buildNativeRedirectAppleScriptArgs({ ...redirectAsCommand, ...change })).toThrow(
    'owned-redirect-as-command-required',
  );
});

function redirectHarness(
  change: { source?: string; recipients?: number; before?: string[]; htmlReadDenied?: boolean; visible?: boolean } = {},
) {
  const marker = 'BRIEF-OWNED-12345678-1234-1234-1234-123456789abc';
  const command = {
    kind: 'redirect',
    marker,
    from: 'qa@example.test',
    nativeAccountId: 'ACCOUNT',
    beforeOutgoingIds: change.before ?? ['900'],
    current: { mailboxId: 'local://STORE/Import/owned', accountKey: 'STORE', messageId: '12', source: 'exact MIME' },
  };
  const calls: string[] = [];
  const content = Object.assign(() => marker, { attachments: () => [{}] });
  const copy = {
    id: () => 902,
    subject: () => `Brief native MIME probe ${marker}`,
    sender: () => command.from,
    toRecipients: () => [],
    ccRecipients: () => [],
    bccRecipients: () => [],
    visible: () => change.visible ?? false,
    htmlContent: () => {
      if (change.htmlReadDenied) throw Error('Access not allowed.');
      return '<p>authored</p>';
    },
    content,
  };
  const outgoing: Array<{ id: () => number }> = [{ id: () => 900 }];
  const message = {
    exists: () => true,
    source: () => change.source ?? 'exact MIME',
    subject: () => `Brief native MIME probe ${marker}`,
    toRecipients: () => Array(change.recipients ?? 0),
    ccRecipients: () => [],
    bccRecipients: () => [],
  };
  const leaf = { name: () => 'owned', messages: { byId: () => message } };
  const mail = {
    accounts: () => [{ id: () => 'ACCOUNT', emailAddresses: () => [command.from] }],
    mailboxes: () => [{ name: () => 'Import', mailboxes: () => [leaf] }],
    outgoingMessages: () => outgoing,
    redirect: (_message: unknown, options: unknown) => {
      expect(_message).toBe(message);
      expect(options).toEqual({ openingWindow: false });
      calls.push('redirect');
      outgoing.push(copy);
      return copy;
    },
    close: (target: unknown, options: unknown) => {
      expect(target).toBe(copy);
      expect(options).toEqual({ saving: 'no' });
      calls.push('close');
      outgoing.pop();
    },
    send: () => {
      throw Error('Send is forbidden');
    },
    save: () => {
      throw Error('Save is a separate phase');
    },
  };
  const execute = () =>
    JSON.parse(
      runInNewContext(fixedNativeProbe + '\nrun();', {
        ObjC: { import: () => {} },
        Application: () => mail,
        $: {
          NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: {} } },
          NSString: { alloc: { initWithDataEncoding: () => ({ js: JSON.stringify(command) }) } },
          NSUTF8StringEncoding: 4,
        },
      }) as string,
    );
  return { execute, calls, outgoing };
}

it('redirects the exact owned recipient-free MIME into one hidden outgoing object and closes without saving', () => {
  const harness = redirectHarness();
  expect(harness.execute()).toMatchObject({
    kind: 'owned-native-redirect',
    id: '902',
    visible: false,
    htmlContent: '<p>authored</p>',
    attachmentCount: 1,
    closedWithoutSaving: true,
  });
  expect(harness.calls).toEqual(['redirect', 'close']);
  expect(harness.outgoing.map((x) => x.id())).toEqual([900]);
});

it('records visible redirects and retains readable diagnostics when Mail denies its write-only HTML property', () => {
  const harness = redirectHarness({ visible: true, htmlReadDenied: true });
  expect(harness.execute()).toMatchObject({
    visible: true,
    bodyContainsMarker: true,
    attachmentCount: 1,
    readError: 'Error: Access not allowed.',
    closedWithoutSaving: true,
  });
  expect(harness.calls).toEqual(['redirect', 'close']);
  expect(harness.outgoing.map((x) => x.id())).toEqual([900]);
});

it.each([{ source: 'changed MIME' }, { recipients: 1 }, { before: [] }])(
  'refuses redirect before mutation when exact ownership or the outgoing baseline changes: %j',
  (change) => {
    const harness = redirectHarness(change);
    expect(harness.execute).toThrow();
    expect(harness.calls).toEqual([]);
  },
);

it('requires an independently configured native account and sender before a probe can access Mail', () => {
  const nativeAccountId = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const from = 'qa@example.invalid';
  expect(() => nativeMailProbeIdentity({})).toThrow();
  expect(() =>
    nativeMailProbeIdentity({ BRIEF_APPLE_MAIL_QA_ACCOUNT_ID: 'bad', BRIEF_APPLE_MAIL_QA_FROM: from }),
  ).toThrow();
  expect(() =>
    nativeMailProbeIdentity({
      BRIEF_APPLE_MAIL_QA_ACCOUNT_ID: nativeAccountId,
      BRIEF_APPLE_MAIL_QA_FROM: from + '\nTo: a@example.invalid',
    }),
  ).toThrow();
  expect(
    nativeMailProbeIdentity({ BRIEF_APPLE_MAIL_QA_ACCOUNT_ID: nativeAccountId, BRIEF_APPLE_MAIL_QA_FROM: from }),
  ).toEqual({ nativeAccountId, from });
});

it('proves the configured sender by exact mailbox identity', () => {
  const sender = { role: 'sender', value: 'Mail-QA@Example.Test' };
  expect(matchesNativeProbeSender([sender], 'mail-qa@example.test')).toBe(true);
  expect(matchesNativeProbeSender([sender], 'qa@example.test')).toBe(false);
  expect(matchesNativeProbeSender([{ ...sender, role: 'to' }], 'mail-qa@example.test')).toBe(false);
});
