import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import type { RenderedEmail, ProviderEvidence } from '../../shared/node/emailComposeProvider';
import { createMailAutomation } from '../../connectors/apple-mail/mail-automation';
import type { MailAutomationCommand, MailAutomationResult } from '../../connectors/apple-mail/mail-automation';
import { buildEmlxIndex, mailVersionRootFromIndexPath } from '../../connectors/apple-mail/emlx';
import { inspectSavedMailSource, type MailMimeInspection } from '../../connectors/apple-mail/mail-mime-proof';
import { defaultEnvelopeIndexOpener } from '../../connectors/apple-mail/envelope-index';
import { mailStoreBinding, readExactMail, type SourceMailRow } from '../../connectors/apple-mail/source-reader';
import type { AppleBinding, MailWriterDeps, NativeMailSnapshot } from '../../connectors/apple-mail/mail-writer';
import { createAppleMailComposeProvider } from './appleMail';

export interface NativeAppleMailDeps {
  /** Source-owned Envelope Index. Its device/inode are the store epoch. */
  readonly indexPath: string;
  readonly resolveAccount: MailWriterDeps['resolveAccount'];
  readonly resolveParent: NonNullable<MailWriterDeps['resolveParent']>;
  readonly journal: MailWriterDeps['journal'];
  /** Main-owned materializer stages actual native files and derives the current semantic fingerprint. */
  readonly materialize: (
    observation: {
      binding: AppleBinding;
      envelope: SourceMailRow;
      sourcePath: string;
      mime: Extract<MailMimeInspection, { kind: 'verified' }>;
      /** Comparison-only HTML; mime.body remains the exact stored body. */
      comparisonHtml: string;
    },
    signal: AbortSignal,
  ) => Promise<RenderedEmail | null>;
  /** The caller may normalize only journal-proven owned native identities. */
  readonly normalizeHtml?: (html: string, binding: AppleBinding) => Promise<string>;
  readonly readSentEvidence: (
    attemptId: string,
    binding: AppleBinding,
    signal: AbortSignal,
  ) => Promise<ProviderEvidence | null>;
  readonly nativeFidelityVerified?: boolean;
  /** Fixture transport only; production uses the fixed osascript child. */
  readonly automation?: {
    runMailCommand(command: MailAutomationCommand, signal: AbortSignal): Promise<MailAutomationResult>;
  };
}

export function appleMailStoreEpoch(indexPath: string): string {
  const binding = mailStoreBinding(indexPath);
  return `${binding.device}:${binding.inode}`;
}

const address = (value: string): string =>
  value
    .replace(/^.*<([^<>]+)>$/, '$1')
    .trim()
    .toLowerCase();
const addresses = (row: SourceMailRow, role: 'to' | 'cc' | 'bcc'): string[] =>
  row.participants.filter((part) => part.role === role).map((part) => address(part.value));
const sameAddresses = (actual: readonly string[], expected: readonly string[]): boolean =>
  JSON.stringify(actual.map(address)) === JSON.stringify(expected.map(address));

/** Mail scripting omits the RFC brackets retained by the Envelope Index. */
function sameRfcMessageId(envelope: string | null, native: string): boolean {
  const token = (value: string | null): string | null => {
    if (!value) return null;
    const bare = value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
    return /^[^\s<>@]+@[^\s<>@]+$/u.test(bare) ? bare : null;
  };
  const expected = token(envelope);
  return expected !== null && expected === token(native);
}

/** The live path reads only exact account-qualified Envelope and EMLX evidence. */
export function createAppleMailNativeProvider(deps: NativeAppleMailDeps) {
  const automation = deps.automation ?? createMailAutomation();
  const read = async (binding: AppleBinding, signal: AbortSignal): Promise<NativeMailSnapshot | null> => {
    if (signal.aborted || !/^[1-9][0-9]{0,15}$/.test(binding.messageId)) return null;
    const firstStore = mailStoreBinding(deps.indexPath);
    const storeEpoch = `${firstStore.device}:${firstStore.inode}`;
    if (binding.storeEpoch !== storeEpoch) return null;
    const account = await deps.resolveAccount(binding.accountId, binding.generation, signal);
    if (!account || account.nativeAccountId !== binding.nativeAccountId || account.storeEpoch !== storeEpoch)
      return null;
    const db = defaultEnvelopeIndexOpener(firstStore.path);
    let row: SourceMailRow | null;
    try {
      row = readExactMail(db, Number(binding.messageId));
    } finally {
      db.close();
    }
    if (
      !row ||
      row.accountKey !== account.nativeAccountId ||
      row.mailboxUrl !== binding.mailboxId ||
      row.rowid !== Number(binding.messageId)
    )
      return null;
    const native = await automation.runMailCommand(
      { kind: 'read', account, mailboxId: binding.mailboxId, messageId: binding.messageId },
      signal,
    );
    if (
      native.kind !== 'read-evidence' ||
      !sameRfcMessageId(row.rfcMessageId, native.rfcMessageId) ||
      native.editorState === 'unknown' ||
      native.recipientCounts.to !== addresses(row, 'to').length ||
      native.recipientCounts.cc !== addresses(row, 'cc').length ||
      native.recipientCounts.bcc !== addresses(row, 'bcc').length
    )
      return null;
    const mailRoot = mailVersionRootFromIndexPath(firstStore.path);
    const index = buildEmlxIndex({ mailRoot, mailboxUrls: [binding.mailboxId], strictPermissions: true });
    const location = index.lookup(row.rowid);
    if (!location || location.partial) return null;
    const mime = await inspectSavedMailSource(
      mailRoot,
      relative(mailRoot, location.path).replaceAll('\\', '/'),
      signal,
    );
    if (
      mime.kind !== 'verified' ||
      (native.source && mime.sourceSha256 !== createHash('sha256').update(native.source).digest('hex'))
    )
      return null;
    let comparisonHtml = mime.body;
    if (mime.mimeType === 'text/html' && deps.normalizeHtml) {
      try {
        comparisonHtml = await deps.normalizeHtml(mime.body, binding);
      } catch {
        return null;
      }
    }
    const message = await deps.materialize(
      { binding, envelope: row, sourcePath: location.path, mime, comparisonHtml },
      signal,
    );
    if (
      !message ||
      message.subject !== row.subject ||
      address(message.from) !== address(row.participants.find((part) => part.role === 'sender')?.value ?? '') ||
      !sameAddresses(message.to, addresses(row, 'to')) ||
      !sameAddresses(message.cc, addresses(row, 'cc')) ||
      !sameAddresses(message.bcc, addresses(row, 'bcc')) ||
      (mime.mimeType === 'text/html' ? message.html !== mime.body : message.text !== mime.body) ||
      message.files.length !== mime.attachments.length ||
      message.files.some(
        (file, i) =>
          file.name !== mime.attachments[i]?.name ||
          file.size !== mime.attachments[i]?.size ||
          file.sha256 !== mime.attachments[i]?.sha256,
      )
    )
      return null;
    const secondStore = mailStoreBinding(deps.indexPath);
    if (
      secondStore.path !== firstStore.path ||
      secondStore.device !== firstStore.device ||
      secondStore.inode !== firstStore.inode
    )
      return null;
    return {
      binding,
      message,
      comparisonHtml,
      revision: { provider: 'apple-mail', token: mime.sourceSha256, semanticFingerprint: message.semanticFingerprint },
      editorState: native.editorState,
      mimeProof: {
        kind: 'verified',
        sourceSha256: mime.sourceSha256,
        attachments: mime.attachments.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
      },
    };
  };
  return createAppleMailComposeProvider({
    ...deps,
    read,
    readRetired: read,
    command: (command, signal) => automation.runMailCommand(command, signal),
  });
}
