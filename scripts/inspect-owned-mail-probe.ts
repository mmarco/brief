import { matchesNativeProbeSender, nativeMailProbeIdentity } from './native-mail-probe-identity';
import { readFile, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { relative } from 'node:path';
import { defaultMailIndexPath } from '../src/connectors/apple-mail/path';
import { buildEmlxIndex, mailVersionRootFromIndexPath } from '../src/connectors/apple-mail/emlx';
import { defaultEnvelopeIndexOpener } from '../src/connectors/apple-mail/envelope-index';
import { readExactMail } from '../src/connectors/apple-mail/source-reader';
import { inspectSavedMailSource } from '../src/connectors/apple-mail/mail-mime-proof';

// Read-only diagnosis of the exact synthetic draft already owned by the draft probe's manifest.
const path = process.argv[2];
if (!path || process.argv.length !== 3) throw new Error('owned manifest path required');
const identity = nativeMailProbeIdentity(process.env);
const stat = await lstat(path);
if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16_384 || stat.mode & 0o077)
  throw new Error('invalid owned manifest');
const manifest = JSON.parse(await readFile(path, 'utf8'));
if (
  manifest.kind !== 'brief-apple-mail-owned-probe' ||
  manifest.nativeAccountId !== identity.nativeAccountId ||
  !/^BRIEF-OWNED-[a-f0-9-]{36}$/.test(manifest.marker) ||
  !/^[1-9][0-9]{0,15}$/.test(manifest.messageId) ||
  !/^[a-f0-9]{64}$/.test(manifest.sourceSha256)
)
  throw new Error('unverified owned identity');
const mailbox = manifest.stage === 'retired' ? manifest.retiredMailboxId : manifest.draftsMailboxId;
const indexPath = defaultMailIndexPath(homedir()),
  envelope = defaultEnvelopeIndexOpener(indexPath);
let row;
try {
  row = readExactMail(envelope, Number(manifest.messageId));
} finally {
  envelope.close();
}
if (
  !row ||
  row.accountKey !== manifest.nativeAccountId ||
  row.mailboxUrl !== mailbox ||
  !row.subject.includes(manifest.marker)
)
  throw new Error('owned native identity changed');
const root = mailVersionRootFromIndexPath(indexPath),
  index = buildEmlxIndex({ mailRoot: root, mailboxUrls: [mailbox], strictPermissions: true });
const location = index.lookup(row.rowid);
if (!location || location.partial) throw new Error('owned source unavailable');
const mime = await inspectSavedMailSource(root, relative(root, location.path), new AbortController().signal);
if (mime.kind !== 'verified' || mime.sourceSha256 !== manifest.sourceSha256 || !mime.body.includes(manifest.marker))
  throw new Error('owned source changed');
process.stdout.write(
  JSON.stringify({
    kind: 'owned-mime-proof',
    fromMatchesConfiguredAddress: matchesNativeProbeSender(row.participants, identity.from),
    mimeType: mime.mimeType,
    realBold: /<strong>Bold<\/strong>|<b>Bold<\/b>/.test(mime.body),
    literalMarkup: /&lt;(strong|html)/.test(mime.body),
    bodyStartsWithHtml: /^\s*<html/i.test(mime.body),
    attachments: mime.attachments.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
  }) + '\n',
);
