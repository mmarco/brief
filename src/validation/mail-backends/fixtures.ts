import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildEmlxFile,
  buildFixtureEnvelopeIndex,
  FIXTURE_INBOX_URL,
  writeFixtureEmlxStore,
} from '../../connectors/apple-mail/test-fixtures';
import { GogGmailClient, type GogSpawnFn } from '../../connectors/gmail/gog-client';
import { fixtureTokens } from '../../connectors/gmail/test-fixtures';
import type { GmailPart } from '../../connectors/gmail/mime';
import type { GmailSourceMessage } from '../../connectors/gmail/source-mapper';
import { bytes, caseHeaders, mime, NOW, type MailCase, type Part } from './corpus';
import { verifyRun, type RunManifest } from './run';

function caseOrdinal(c: MailCase): number {
  const match = /^case-([0-9]+)$/.exec(c.id);
  const ordinal = Number(match?.[1]);
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new Error('invalid-case-id');
  return ordinal;
}
export function crosswalk(c: MailCase, _index: number) {
  const ordinal = caseOrdinal(c);
  return {
    caseId: c.id,
    account: c.account,
    gmail: `fixture${ordinal}`,
    appleRowId: ordinal,
    imap: { folder: c.folder, header: c.id },
    rfcMessageId: c.rfcId,
  };
}
export function gmailResource(c: MailCase, index: number): { message: GmailSourceMessage; files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  function map(p: Part, key: string): GmailPart {
    const headers = [
      { name: 'Content-Type', value: `${p.type}${p.charset ? `; charset=${p.charset}` : ''}` },
      ...(p.disposition ? [{ name: 'Content-Disposition', value: p.disposition }] : []),
      ...(p.contentId ? [{ name: 'Content-ID', value: p.contentId }] : []),
    ];
    if (p.children)
      return {
        partId: key,
        mimeType: p.type,
        headers,
        parts: p.children.map((child, i) => map(child, key ? `${key}.${i}` : String(i))),
      };
    const data = bytes(p);
    // Model provider-backed attachments rather than copying large bytes into the source envelope.
    if (p.filename) {
      const attachmentId = `attachment-${key || 'root'}`;
      files.set(attachmentId, data);
      return {
        partId: key,
        mimeType: p.type,
        filename: p.filename,
        headers,
        body: { attachmentId, size: data.length },
      };
    }
    return { partId: key, mimeType: p.type, headers, body: { data: data.toString('base64url'), size: data.length } };
  }
  const payload = map(c.part, '');
  payload.headers = [...caseHeaders(c), ...(payload.headers ?? [])];
  return {
    message: {
      id: crosswalk(c, index).gmail,
      threadId: `thread${caseOrdinal(c)}`,
      labelIds: c.labels,
      ...(c.received === null ? {} : { internalDate: String(c.received) }),
      historyId: '100',
      payload,
    },
    files,
  };
}
export function gmailFixtureClient(
  run: RunManifest,
  cases: MailCase[],
  account: 'a' | 'b',
  history: { ids: string[]; revision: string } = { ids: [], revision: '100' },
): GogGmailClient {
  verifyRun(run);
  const resources = new Map(
    cases.map((c, i) => {
      const r = gmailResource(c, i);
      return [r.message.id, { c, ...r }] as const;
    }),
  );
  const spawnFn: GogSpawnFn = async (args, _env, signal) => {
    signal?.throwIfAborted();
    const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
    if (args[0] === 'api') {
      const params = JSON.parse(args[args.indexOf('--params') + 1] ?? '{}') as { pageToken?: string };
      if (args[4] === 'users.getProfile') return ok({ emailAddress: `fixture-${account}@gmail.com`, historyId: '100' });
      if (args[4] === 'users.history.list')
        return ok({
          historyId: history.revision,
          history: history.ids.length ? [{ id: history.revision, messages: history.ids.map((id) => ({ id })) }] : [],
        });
      if (args[4] === 'users.messages.list') {
        const eligible = [...resources.values()].filter((r) => r.c.account === account && r.c.local !== 'local-only');
        const start = Number(params.pageToken ?? 0),
          page = eligible.slice(start, start + 25);
        return ok({
          messages: page.map((r) => ({ id: r.message.id })),
          ...(start + 25 < eligible.length ? { nextPageToken: String(start + 25) } : {}),
        });
      }
    }
    if (args[0] === 'gmail' && args[1] === 'raw') {
      const found = resources.get(args[2]!);
      if (found && found.c.account === account) return ok(found.message);
    }
    if (args[0] === 'gmail' && args[1] === 'attachment') {
      const found = resources.get(args[2]!),
        attachment = found?.files.get(args[3]!);
      const out = args[args.indexOf('--out') + 1];
      if (attachment && out) {
        writeFileSync(out, attachment, { mode: 0o600 });
        return ok({ size: attachment.length });
      }
    }
    return {
      code: 1,
      stdout: '',
      stderr: JSON.stringify({ error: { code: 404, message: 'fixture missing', status: 'NOT_FOUND' } }),
    };
  };
  return new GogGmailClient({
    binaryPath: '/unused',
    gogHome: join(run.root, 'gog'),
    tokens: fixtureTokens(),
    credentials: { clientId: 'fixture', clientSecret: 'fixture' },
    spawnFn,
    fetchImpl: async () => {
      throw new Error('unexpected-network');
    },
  });
}

export async function appleFixture(run: RunManifest, cases: MailCase[]): Promise<string> {
  verifyRun(run);
  const mailRoot = join(run.root, 'Mail');
  mkdirSync(join(mailRoot, 'MailData'), { recursive: true, mode: 0o700 });
  const path = join(mailRoot, 'MailData', 'Envelope Index');
  const source = buildFixtureEnvelopeIndex(
    cases.map((c) => ({
      rowid: caseOrdinal(c),
      messageIdHeader: c.rfcId,
      subject: c.id === 'case-35' ? 'café' : (c.headers.find((h) => h.name === 'Subject')?.value ?? c.id),
      subjectPrefix: '',
      summary: '',
      senderAddress: c.id === 'case-40' ? 'sender@work.test' : 'fixture-sender@gmail.com',
      senderName: c.id === 'case-40' ? 'Worker' : 'Sender',
      recipients: [],
      dateReceivedSec: (c.received ?? 0) / 1000,
      dateSentSec: c.sent ? Date.parse(c.sent) / 1000 : 0,
      conversationId: caseOrdinal(c),
      deleted: 0,
      mailboxUrl:
        c.account === 'a' ? FIXTURE_INBOX_URL.replace('INBOX', c.folder) : `imap://SECOND-ACCOUNT/${c.folder}`,
    })),
  );
  source.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
  for (const c of cases) {
    const roles = caseHeaders(c).filter((h) => ['To', 'Cc', 'Bcc'].includes(h.name));
    for (const [position, h] of roles.entries()) {
      const id = source.prepare('INSERT INTO addresses(address,comment) VALUES(?,?)').run(h.value, '').lastInsertRowid;
      source
        .prepare('INSERT INTO recipients(message,address,type,position) VALUES(?,?,?,?)')
        .run(caseOrdinal(c), id, ['To', 'Cc', 'Bcc'].indexOf(h.name), position);
    }
    if (c.id === 'case-18')
      source
        .prepare('UPDATE messages SET message_id=?,conversation_id=? WHERE ROWID=?')
        .run(9223372036854775806n, 9223372036854775805n, caseOrdinal(c));
    if (c.id === 'case-41')
      source.prepare('UPDATE messages SET conversation_id=NULL WHERE ROWID=?').run(caseOrdinal(c));
  }
  await source.backup(path);
  source.close();
  // The existing file-store fixture assumes account A. Account B gets an explicit separate store below.
  for (const c of cases) {
    if (c.local === 'missing') continue;
    const files = [
      { rowid: caseOrdinal(c), contents: buildEmlxFile(mime(c).toString('utf8')), partial: c.local === 'partial' },
    ];
    writeFixtureEmlxStore({
      mailRoot,
      files,
      folder: c.folder,
      ...(c.account === 'b' ? { accountUuid: 'SECOND-ACCOUNT' } : {}),
    });
  }
  return path;
}
export const FIXTURE_CLOCK = NOW;
