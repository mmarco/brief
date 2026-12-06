import { describe, expect, it, vi } from 'vitest';
import { Script } from 'node:vm';
import {
  createMailAutomation,
  mailChildSpawnOptions,
  mailboxPathFromUrl,
  type MailAutomationCommand,
} from './mail-automation';

const account = {
  accountId: 'brief-account',
  nativeAccountId: 'mail-account',
  storeEpoch: 'epoch-1',
  draftsMailboxId: 'imap://mail-account/Drafts',
  trashMailboxId: 'imap://mail-account/Deleted%20Messages',
};

describe('Mail automation boundary', () => {
  it.each([
    ['hidden', false, 'Owned subject', 'me@example.test', '<owned@example.test>', 'dispatch-accepted', 1],
    ['visible', true, 'Owned subject', 'me@example.test', '<owned@example.test>', 'unavailable', 0],
    ['unsaved subject', true, 'Changed subject', 'me@example.test', '<owned@example.test>', 'unavailable', 0],
    ['sender display name', true, 'Owned subject', 'Me <me@example.test>', '<owned@example.test>', 'unavailable', 0],
    ['other account', true, 'Other subject', 'other@example.test', '<owned@example.test>', 'dispatch-accepted', 1],
    ['missing RFC proof', false, 'Owned subject', 'me@example.test', '', 'unavailable', 0],
  ] as const)(
    '%s send guard retains exact draft identity',
    async (_name, visible, editorSubject, editorSender, rfcId, kind, sendCount) => {
      let sends = 0;
      const hidden = {
        id: () => 'cached',
        visible: () => visible,
        subject: () => editorSubject,
        sender: () => editorSender,
      };
      const content = Object.assign(() => 'Owned body', { attachments: () => [] });
      const opened = {
        id: () => 'fresh',
        visible: () => true,
        subject: () => 'Owned subject',
        sender: () => 'me@example.test',
        content,
        toRecipients: () => [],
        ccRecipients: () => [],
        bccRecipients: () => [],
      };
      const message = {
        exists: () => true,
        id: () => 12,
        messageId: () => rfcId,
        source: () => 'From: me@example.test\r\nMessage-ID: <owned@example.test>\r\n\r\nOwned body',
        subject: () => 'Owned subject',
        content: () => 'Owned body',
        mailAttachments: () => [],
      };
      const outgoing: Array<{ id: () => string; visible: () => boolean; subject: () => string; sender: () => string }> =
        [hidden];
      const box = { name: () => 'Drafts', mailboxes: () => [], messages: { byId: () => message } };
      const mail = {
        accounts: () => [
          { id: () => account.nativeAccountId, emailAddresses: () => ['me@example.test'], mailboxes: () => [box] },
        ],
        outgoingMessages: () => outgoing,
        open: () => {
          outgoing.push(opened);
        },
        send: (candidate: unknown) => {
          expect(candidate).toBe(opened);
          sends++;
          return true;
        },
      };
      const automation = createMailAutomation({
        execute: async (argv, input) => ({
          stdout: new Script(`${argv[4]};run();`).runInNewContext({
            ObjC: { import: () => {} },
            Application: () => mail,
            $: {
              NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: input } },
              NSString: { alloc: { initWithDataEncoding: (value: string) => ({ js: value }) } },
              NSUTF8StringEncoding: 4,
            },
          }),
          stderr: '',
          exitCode: 0,
        }),
      });
      const result = await automation.runMailCommand(
        {
          kind: 'dispatch',
          account,
          operationId: 'owned-operation',
          messageId: '12',
          mailboxId: account.draftsMailboxId,
          expected: { from: 'me@example.test', to: [], cc: [], bcc: [], subject: 'Owned subject' },
        },
        new AbortController().signal,
      );
      expect(result).toEqual(
        kind === 'dispatch-accepted'
          ? { kind, rfcMessageId: '<owned@example.test>' }
          : { kind, code: rfcId ? 'native-editor-present' : 'message-id-proof-unavailable' },
      );
      expect(sends).toBe(sendCount);
      expect(outgoing[0]).toBe(hidden);
      expect(hidden.visible()).toBe(visible);
    },
  );

  it.each([
    ['exact visible editor', true, 'Owned subject', 'me@example.test', 'open'],
    ['changed unsaved subject', true, 'Changed subject', 'me@example.test', 'unknown'],
    ['changed sender display name', true, 'Owned subject', 'Me <me@example.test>', 'unknown'],
    ['other account editor', true, 'Other subject', 'other@example.test', 'closed'],
    ['hidden cached outgoing', false, 'Owned subject', 'me@example.test', 'closed'],
  ] as const)('reads %s conservatively', async (_name, visible, editorSubject, editorSender, editorState) => {
    const message = {
      exists: () => true,
      id: () => 12,
      messageId: () => '<owned@example.test>',
      source: () => 'From: me@example.test\r\nMessage-ID: <owned@example.test>\r\n\r\nOwned body',
      subject: () => 'Owned subject',
      sender: () => 'me@example.test',
      toRecipients: () => [],
      ccRecipients: () => [],
      bccRecipients: () => [],
    };
    const box = { name: () => 'Drafts', mailboxes: () => [], messages: { byId: () => message } };
    const mail = {
      accounts: () => [
        { id: () => account.nativeAccountId, emailAddresses: () => ['me@example.test'], mailboxes: () => [box] },
      ],
      outgoingMessages: () => [{ visible: () => visible, subject: () => editorSubject, sender: () => editorSender }],
    };
    const automation = createMailAutomation({
      execute: async (argv, input) => ({
        stdout: new Script(`${argv[4]};run();`).runInNewContext({
          ObjC: { import: () => {} },
          Application: () => mail,
          $: {
            NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: input } },
            NSString: { alloc: { initWithDataEncoding: (value: string) => ({ js: value }) } },
            NSUTF8StringEncoding: 4,
          },
        }),
        stderr: '',
        exitCode: 0,
      }),
    });
    const result = await automation.runMailCommand(
      { kind: 'read', account, messageId: '12', mailboxId: account.draftsMailboxId },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ kind: 'read-evidence', editorState });
  });
  it.each(['candidate-reference', 'save-response'])(
    'keeps one native save through transient %s failure during read-only settlement',
    async (failure) => {
      let saves = 0,
        reads = 0,
        children = 0;
      const candidate = {
        exists: () => true,
        id: () => 2,
        subject: () => {
          if (++reads === 1 && failure === 'candidate-reference') throw new Error('stale native object');
          return 'Owned subject';
        },
        sender: () => 'me@example.test',
        toRecipients: () => [],
        ccRecipients: () => [],
        bccRecipients: () => [],
      };
      const messages = Object.assign(() => (saves ? [{ id: () => 1 }, { id: () => 2 }] : [{ id: () => 1 }]), {
        byId: () => candidate,
      });
      const box = { name: () => 'Drafts', mailboxes: () => [], messages };
      const mail = {
        accounts: () => [
          { id: () => account.nativeAccountId, emailAddresses: () => ['me@example.test'], mailboxes: () => [box] },
        ],
        OutgoingMessage: () => ({ recipients: () => [], content: { attachments: [] } }),
        outgoingMessages: [],
        save: () => {
          saves++;
          if (failure === 'save-response') throw new Error("Can't get object after saving");
        },
      };
      const automation = createMailAutomation({
        execute: async (argv, input) => {
          children++;
          try {
            const stdout = new Script(`${argv[4]};run();`).runInNewContext({
              ObjC: { import: () => {} },
              Application: () => mail,
              $: {
                NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: input } },
                NSString: { alloc: { initWithDataEncoding: (value: string) => ({ js: value }) } },
                NSUTF8StringEncoding: 4,
                NSThread: { sleepForTimeInterval: () => {} },
              },
            });
            return { stdout, stderr: '', exitCode: 0 };
          } catch (error) {
            return { stdout: '', stderr: String(error), exitCode: 1 };
          }
        },
      });
      const result = await automation.runMailCommand(
        {
          kind: 'create',
          account,
          operationId: 'owned-operation',
          from: 'me@example.test',
          to: [],
          cc: [],
          bcc: [],
          subject: 'Owned subject',
          html: '<p>Owned body</p>',
          attachments: [],
          parent: null,
        },
        new AbortController().signal,
      );
      expect(result).toEqual({ kind: 'created', messageId: '2', mailboxId: account.draftsMailboxId });
      expect(saves).toBe(1);
      expect(children).toBe(2);
      expect(reads).toBe(failure === 'candidate-reference' ? 2 : 1);
    },
  );
  it('maps an Envelope mailbox URL only for its exact account and safe hierarchy', () => {
    expect(mailboxPathFromUrl('mail-account', 'imap://mail-account/INBOX/Team')).toEqual(['INBOX', 'Team']);
    expect(() => mailboxPathFromUrl('other', 'imap://mail-account/Drafts')).toThrow(/account/);
    expect(() => mailboxPathFromUrl('mail-account', 'imap://mail-account/INBOX%2FTeam')).toThrow(/mailbox/);
  });

  it('sends user data through stdin with fixed script arguments and serializes accounts', async () => {
    const calls: Array<{ argv: readonly string[]; input: string }> = [];
    const automation = createMailAutomation({
      execute: async (argv, input) => {
        calls.push({ argv, input });
        return {
          stdout: '{"kind":"created","messageId":"123","mailboxId":"imap://mail-account/Drafts"}',
          stderr: '',
          exitCode: 0,
        };
      },
    });
    const command: MailAutomationCommand = {
      kind: 'create',
      account,
      operationId: 'op1',
      from: 'owner@example.test',
      to: ['target@example.test'],
      cc: [],
      bcc: [],
      subject: 'same subject',
      html: '<b>private body</b>',
      attachments: [],
      parent: null,
    };
    const result = await automation.runMailCommand(command, new AbortController().signal);
    expect(result).toEqual({ kind: 'created', messageId: '123', mailboxId: account.draftsMailboxId });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.argv).not.toContain('private body');
    expect(calls[0]?.input).toContain('private body');
    expect(JSON.parse(calls[0]!.input).kind).toBe('create');
    expect(() => new Script(calls[0]!.argv[4]!)).not.toThrow();
    expect(calls[0]!.argv[4]).toContain('mail.delete(outgoing.recipients())');
    expect(calls[0]!.argv[4]).toContain('outgoing.recipients().length !== 0');
  });

  it('accepts a bounded account/mailbox crosswalk without message content', async () => {
    const automation = createMailAutomation({
      execute: async () => ({
        stdout:
          '{"kind":"crosswalk","nativeAccountId":"mail-account","mailboxes":[{"path":["Drafts"],"name":"Drafts"}],"emailAddresses":["owner@example.test"],"rolePaths":{"drafts":[["Drafts"]],"trash":[]}}',
        stderr: '',
        exitCode: 0,
      }),
    });
    expect(await automation.runMailCommand({ kind: 'probe-crosswalk', account }, new AbortController().signal)).toEqual(
      {
        kind: 'crosswalk',
        nativeAccountId: 'mail-account',
        mailboxes: [{ path: ['Drafts'], name: 'Drafts' }],
        emailAddresses: ['owner@example.test'],
        rolePaths: { drafts: [['Drafts']], trash: [] },
      },
    );
  });

  it('rejects native results that bind a created or moved draft to another mailbox', async () => {
    const automation = createMailAutomation({
      execute: async () => ({
        stdout: '{"kind":"created","messageId":"921","mailboxId":"imap://other/Drafts"}',
        stderr: '',
        exitCode: 0,
      }),
    });
    const created = await automation.runMailCommand(
      {
        kind: 'create',
        account,
        operationId: 'op',
        from: 'owner@example.test',
        to: [],
        cc: [],
        bcc: [],
        subject: 'x',
        html: '<p>x</p>',
        attachments: [],
        parent: null,
      },
      new AbortController().signal,
    );
    expect(created).toEqual({ kind: 'unknown', code: 'invalid-native-result' });
  });

  it('accepts an exact Trash binding when Mail rotates the message ID during move', async () => {
    const automation = createMailAutomation({
      execute: async () => ({
        stdout: JSON.stringify({ kind: 'moved', messageId: '961', mailboxId: account.trashMailboxId }),
        stderr: '',
        exitCode: 0,
      }),
    });
    expect(
      await automation.runMailCommand(
        { kind: 'retire', account, operationId: 'op', messageId: '960', mailboxId: account.draftsMailboxId },
        new AbortController().signal,
      ),
    ).toEqual({
      kind: 'moved',
      messageId: '961',
      mailboxId: account.trashMailboxId,
    });
  });

  it('retains bounded child failure diagnostics without replaying a native mutation', async () => {
    const diagnostics: { exitCode: number | null; stderr: string }[] = [];
    const execute = vi.fn().mockResolvedValue({ stdout: '', stderr: 'synthetic native error', exitCode: 1 });
    const automation = createMailAutomation({ execute, onDiagnostic: (value) => diagnostics.push(value) });
    expect(
      await automation.runMailCommand(
        {
          kind: 'create',
          account,
          operationId: 'op',
          from: 'owner@example.test',
          to: [],
          cc: [],
          bcc: [],
          subject: 'x',
          html: '<p>x</p>',
          attachments: [],
          parent: null,
        },
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'unknown', code: 'native-failed' });
    expect(diagnostics).toEqual([{ exitCode: 1, stderr: 'synthetic native error' }]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('rejects an unowned mutation before invoking a child', async () => {
    const execute = vi.fn();
    const automation = createMailAutomation({ execute });
    await expect(
      automation.runMailCommand(
        {
          kind: 'retire',
          account,
          operationId: 'op2',
          messageId: '',
          mailboxId: 'drafts',
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/identity/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('returns an uncertain result on a child timeout without retrying', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('child-timeout'));
    const automation = createMailAutomation({ execute });
    const result = await automation.runMailCommand(
      {
        kind: 'read',
        account,
        messageId: 'm1',
        mailboxId: account.draftsMailboxId,
      },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: 'unknown', code: 'child-timeout' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('aborts an owned Apple event after 15 seconds without a second command', async () => {
    vi.useFakeTimers();
    try {
      const execute = vi.fn(
        (_argv: readonly string[], _input: string, signal: AbortSignal) =>
          new Promise<never>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
          ),
      );
      const automation = createMailAutomation({ execute });
      const pending = automation.runMailCommand(
        { kind: 'read', account, messageId: 'm1', mailboxId: account.draftsMailboxId },
        new AbortController().signal,
      );
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toEqual({ kind: 'unknown', code: 'apple-event-timeout' });
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Value: protects=gate-dev-switches-at-build-time decision 6 (review: osascript inherited Brief's whole
// environment); fails_when=osascript receives a secret from the launching shell, or loses the locale it uses to
// encode text that is not ASCII.
describe('mailChildSpawnOptions', () => {
  it('gives osascript a minimal environment that keeps the locale', () => {
    const env = { PATH: '/usr/bin', HOME: '/Users/x', LC_ALL: 'pt_PT.UTF-8', ANTHROPIC_API_KEY: 'sk-ant-secret' };
    expect(mailChildSpawnOptions(env)).toEqual({
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { PATH: '/usr/bin', HOME: '/Users/x', LC_ALL: 'pt_PT.UTF-8' },
    });
  });
});
