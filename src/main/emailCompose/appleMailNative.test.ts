import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFixtureEnvelopeIndex, writeFixtureEmlxStore } from '../../connectors/apple-mail/test-fixtures';
import { buildEmlxIndex } from '../../connectors/apple-mail/emlx';
import { inspectSavedMailSource } from '../../connectors/apple-mail/mail-mime-proof';
import { defaultEnvelopeIndexOpener } from '../../connectors/apple-mail/envelope-index';
import { readExactMail } from '../../connectors/apple-mail/source-reader';
import type { AppleBinding, NativeMailSnapshot } from '../../connectors/apple-mail/mail-writer';
import { normalizeAppleMailGeneratedWrapper } from '../../shared/node/appleMailRichText';
import { appleMailStoreEpoch, createAppleMailNativeProvider } from './appleMailNative';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('native Apple Mail readonly factory', () => {
  it('passes only a verified MIME body through the exact owned-binding comparison path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-apple-wrapper-'));
    roots.push(root);
    const mailRoot = join(root, 'V10');
    const indexDir = join(mailRoot, 'MailData');
    mkdirSync(indexDir, { recursive: true });
    const indexPath = join(indexDir, 'Envelope Index');
    const accountId = 'A';
    const mailboxId = 'imap://A/Drafts';
    const authored =
      '<p>Bold <b>text</b> <a href="https://example.com/">named link</a> café 🦊</p>' +
      '<blockquote type="cite"><p>Authored quote</p></blockquote>';
    const body =
      '<html aria-label="message body"><head></head><body dir="auto" ' +
      'style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;">' +
      '<div class="Apple-Mail-URLShareUserContentTopClass"><br></div>' +
      '<div class="Apple-Mail-URLShareWrapperClass" style="position: relative !important;">' +
      '<blockquote type="cite" style="border-left-style: none; color: inherit; padding: inherit; margin: inherit;">' +
      authored +
      '</blockquote></div></body></html>';
    const source =
      'From: owner@example.test\r\nTo: target@example.test\r\nSubject: Exact\r\n' +
      'Message-ID: <m@example.test>\r\nMIME-Version: 1.0\r\n' +
      'Content-Type: text/html; charset=utf-8\r\n\r\n' +
      body;
    const bytes = Buffer.from(source);
    writeFixtureEmlxStore({
      mailRoot,
      accountUuid: accountId,
      folder: 'Drafts',
      files: [{ rowid: 12, contents: Buffer.concat([Buffer.from(`${bytes.length}\n`), bytes]) }],
    });
    const db = buildFixtureEnvelopeIndex([
      {
        rowid: 12,
        messageIdHeader: '<m@example.test>',
        subject: 'Exact',
        subjectPrefix: '',
        summary: '',
        senderAddress: 'owner@example.test',
        senderName: '',
        recipients: ['target@example.test'],
        dateSentSec: 0,
        dateReceivedSec: 0,
        conversationId: 0,
        deleted: 0,
        mailboxUrl: mailboxId,
      },
    ]);
    db.prepare('UPDATE recipients SET message=12,type=0').run();
    await db.backup(indexPath);
    db.close();
    const binding: AppleBinding = {
      provider: 'apple-mail',
      accountId: 'brief-account',
      generation: 1,
      nativeAccountId: accountId,
      storeEpoch: appleMailStoreEpoch(indexPath),
      mailboxId,
      messageId: '12',
    };
    let nativeSource = source;
    const normalizeHtml = vi.fn(async (html: string, owner: AppleBinding) => {
      expect(owner).toEqual(binding);
      const result = normalizeAppleMailGeneratedWrapper(html);
      return result.kind === 'normalized' ? result.html : html;
    });
    const materialize = vi.fn(async ({ mime, comparisonHtml }: { mime: { body: string }; comparisonHtml: string }) => {
      expect(comparisonHtml).toBe(authored);
      return {
        from: 'owner@example.test',
        to: ['target@example.test'],
        cc: [],
        bcc: [],
        subject: 'Exact',
        html: mime.body,
        text: 'authoritative only after comparison',
        files: [],
        thread: null,
        semanticFingerprint: 'prepared-fingerprint',
      };
    });
    const provider = createAppleMailNativeProvider({
      indexPath,
      resolveAccount: async () => ({
        accountId: binding.accountId,
        nativeAccountId: accountId,
        storeEpoch: binding.storeEpoch,
        draftsMailboxId: mailboxId,
        trashMailboxId: 'imap://A/Deleted%20Messages',
      }),
      resolveParent: async () => null,
      journal: async () => {},
      materialize,
      normalizeHtml,
      readSentEvidence: async () => null,
      automation: {
        runMailCommand: async () => ({
          kind: 'read-evidence',
          mailboxId,
          messageId: '12',
          rfcMessageId: 'm@example.test',
          source: nativeSource,
          recipientCounts: { to: 1, cc: 0, bcc: 0 },
          editorState: 'closed',
        }),
      },
    });
    const first = await provider.readDraft(binding, new AbortController().signal);
    expect(first.kind).toBe('found');
    if (first.kind !== 'found') return;
    const snapshot = first.snapshot as NativeMailSnapshot;
    expect(snapshot.message.html).toBe(body);
    expect(snapshot.comparisonHtml).toBe(authored);
    expect(snapshot.revision.token).toBe(createHash('sha256').update(source).digest('hex'));
    expect(snapshot.mimeProof.sourceSha256).toBe(snapshot.revision.token);
    expect(normalizeHtml).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledOnce();

    nativeSource = source.replace('Authored quote', 'Changed quote');
    expect((await provider.readDraft(binding, new AbortController().signal)).kind).toBe('gone');
    expect(normalizeHtml).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledOnce();
  });

  it.each([
    ['<m@example.test>', 'found'],
    ['m@example.test', 'found'],
    ['other@example.test', 'gone'],
    ['M@example.test', 'gone'],
    ['<m@example.test', 'gone'],
    ['m@example.test>', 'gone'],
    [' m@example.test ', 'gone'],
    ['m@example.test\r\nInjected: value', 'gone'],
  ])('compares native Message-ID %j without weakening stored MIME identity (%s)', async (nativeMessageId, expected) => {
    const root = mkdtempSync(join(tmpdir(), 'brief-apple-factory-'));
    roots.push(root);
    const mailRoot = join(root, 'V10');
    const indexDir = join(mailRoot, 'MailData');
    mkdirSync(indexDir, { recursive: true });
    const indexPath = join(indexDir, 'Envelope Index');
    const accountId = 'A';
    const mailboxId = 'imap://A/Drafts';
    const source =
      'From: owner@example.test\r\nTo: target@example.test\r\nSubject: Actual\r\nMessage-ID: <m@example.test>\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Edited in Mail</p>';
    const bytes = Buffer.from(source);
    writeFixtureEmlxStore({
      mailRoot,
      accountUuid: accountId,
      folder: 'Drafts',
      files: [{ rowid: 12, contents: Buffer.concat([Buffer.from(`${bytes.length}\n`), bytes]) }],
    });
    const db = buildFixtureEnvelopeIndex([
      {
        rowid: 12,
        messageIdHeader: '<m@example.test>',
        subject: 'Actual',
        subjectPrefix: '',
        summary: '',
        senderAddress: 'owner@example.test',
        senderName: '',
        recipients: ['target@example.test'],
        dateSentSec: 0,
        dateReceivedSec: 0,
        conversationId: 0,
        deleted: 0,
        mailboxUrl: mailboxId,
      },
    ]);
    db.prepare('UPDATE recipients SET message=12,type=0').run();
    await db.backup(indexPath);
    db.close();
    const binding: AppleBinding = {
      provider: 'apple-mail',
      accountId: 'brief-account',
      generation: 1,
      nativeAccountId: accountId,
      storeEpoch: appleMailStoreEpoch(indexPath),
      mailboxId,
      messageId: '12',
    };
    const readDb = defaultEnvelopeIndexOpener(indexPath);
    expect(readDb.prepare('SELECT message,type FROM recipients').all()).toEqual([{ message: 12, type: 0 }]);
    const row = readExactMail(readDb, 12);
    readDb.close();
    expect(row?.rfcMessageId).toBe('<m@example.test>');
    expect(row?.participants.filter((part) => part.role === 'to')).toHaveLength(1);
    const location = buildEmlxIndex({ mailRoot, mailboxUrls: [mailboxId] }).lookup(12);
    expect(location).toBeDefined();
    const inspected = await inspectSavedMailSource(
      mailRoot,
      location!.path.slice(mailRoot.length + 1).replaceAll('\\', '/'),
      new AbortController().signal,
    );
    expect(inspected.kind).toBe('verified');
    if (inspected.kind === 'verified')
      expect(inspected.sourceSha256).toBe(createHash('sha256').update(source).digest('hex'));
    const command = vi.fn().mockResolvedValue({
      kind: 'read-evidence',
      mailboxId,
      messageId: '12',
      rfcMessageId: nativeMessageId,
      source,
      recipientCounts: { to: 1, cc: 0, bcc: 0 },
      editorState: 'closed',
    });
    const materialize = vi.fn().mockImplementation(async ({ mime }) => ({
      from: 'owner@example.test',
      to: ['target@example.test'],
      cc: [],
      bcc: [],
      subject: 'Actual',
      html: mime.body,
      text: '',
      files: [],
      thread: null,
      semanticFingerprint: 'actual-fingerprint',
    }));
    const provider = createAppleMailNativeProvider({
      indexPath,
      resolveAccount: async () => ({
        accountId: binding.accountId,
        nativeAccountId: accountId,
        storeEpoch: binding.storeEpoch,
        draftsMailboxId: mailboxId,
        trashMailboxId: 'imap://A/Deleted%20Messages',
      }),
      resolveParent: async () => null,
      journal: async () => {},
      materialize,
      readSentEvidence: async () => null,
      automation: { runMailCommand: command },
    });
    const observed = await provider.readDraft(binding, new AbortController().signal);
    expect(command).toHaveBeenCalledOnce();
    expect(observed.kind).toBe(expected);
    if (expected === 'gone') expect(materialize).not.toHaveBeenCalled();
    if (observed.kind !== 'found') return;
    expect(observed.snapshot.message.html).toBe('<p>Edited in Mail</p>');
    expect(observed.snapshot.revision.token).toMatch(/^[a-f0-9]{64}$/);
    expect(materialize).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledOnce();
  });
});
