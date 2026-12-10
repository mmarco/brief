import { writeFile } from 'node:fs/promises';
import type { GmailPart } from '../../connectors/gmail/mime';
import { GmailSourceAbsentError, type GmailSourceClient } from '../../connectors/gmail/source-client';
import type { GmailSourceMessage } from '../../connectors/gmail/source-mapper';
import { bytes, caseHeaders, NOW, type MailCase, type Part } from './corpus';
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
/**
 * The Gmail source of one fixture account, in memory: list pages of 25, the history ids that `history` names, the
 * resources of `cases` and their attachment bytes. A message or file the account does not hold is absent, as the
 * browser client reports it.
 */
export function gmailFixtureClient(
  run: RunManifest,
  cases: MailCase[],
  account: 'a' | 'b',
  history: { ids: string[]; revision: string } = { ids: [], revision: '100' },
): GmailSourceClient {
  verifyRun(run);
  const resources = new Map(
    cases.map((c, i) => {
      const r = gmailResource(c, i);
      return [r.message.id, { c, ...r }] as const;
    }),
  );
  const own = (id: string) => {
    const found = resources.get(id);
    if (!found || found.c.account !== account) throw new GmailSourceAbsentError();
    return found;
  };
  return {
    concurrency: 1,
    async getProfile() {
      return { emailAddress: `fixture-${account}@gmail.com`, historyId: '100' };
    },
    async listSourceMessages(_q, pageToken) {
      const eligible = [...resources.values()].filter((r) => r.c.account === account && r.c.local !== 'local-only');
      const start = Number(pageToken ?? 0),
        page = eligible.slice(start, start + 25);
      return {
        ids: page.map((r) => r.message.id),
        ...(start + 25 < eligible.length ? { nextPageToken: String(start + 25) } : {}),
      };
    },
    async getSourceMessage(id) {
      return structuredClone(own(id).message);
    },
    async sourceHistory() {
      return { ids: [...history.ids], historyId: history.revision };
    },
    async downloadSourceAttachment(messageId, attachmentId, path, signal) {
      signal?.throwIfAborted();
      const attachment = own(messageId).files.get(attachmentId);
      if (!attachment) throw new GmailSourceAbsentError();
      await writeFile(path, attachment, { mode: 0o600, flag: 'wx' });
    },
    async readMutedThreadPage(_after, signal) {
      signal?.throwIfAborted();
      return { threadIds: [], nextPageToken: null, complete: true };
    },
  };
}

export const FIXTURE_CLOCK = NOW;
