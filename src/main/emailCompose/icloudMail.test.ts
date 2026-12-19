/**
 * The iCloud Mail compose provider (add-browser-session-sources task 10.4): every save is confirmed from the message
 * that iCloud Mail stores, with exact files and the stored-MIME fidelity check; a failed save claims nothing; a send
 * while the session needs sign-in dispatches nothing; composition stays unavailable until the fidelity check is
 * verified on a real account.
 */
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { RenderedEmail, VerifiedComposeFile } from '../../shared/node/emailComposeProvider';
import type { StoredMessage } from '../../connectors/apple-mail/browser/storedMessage';
import { createIcloudMailComposeProvider, icloudBinding, type IcloudComposeWriter } from './icloudMail';

const FROM = 'ada.mail@icloud.example';
const fence = { provider: 'apple-mail' as const, accountId: 'acc-1', generation: 1 };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const FILE_BYTES = Buffer.from([0, 1, 2, 0xff, 0x80]);
const file: VerifiedComposeFile = {
  id: 'f1',
  name: 'plan.bin',
  mimeType: 'application/octet-stream',
  size: FILE_BYTES.length,
  sha256: sha(FILE_BYTES),
  path: '/private/plan.bin',
};
const HTML = '<p>Hello <strong>Dee</strong>, see <a href="https://example.com/p">the plan</a>.</p>';
const message = (o: Partial<RenderedEmail> = {}): RenderedEmail => ({
  from: FROM,
  to: ['dee@example.com'],
  cc: [],
  bcc: [],
  subject: 'Plan',
  html: HTML,
  text: 'Hello Dee, see the plan.',
  semanticFingerprint: 'fp',
  files: [file],
  thread: null,
  ...o,
});

/** An in-memory iCloud Mail with the writer's contract. `lose` drops the files of the next save. */
function fakeIcloud() {
  const drafts = new Map<number, Buffer>();
  const parts = new Map<string, { name: string; bytes: Buffer }>();
  let next = 10;
  const state = { lose: false, signedIn: true, sends: 0, saves: [] as Array<{ replaces?: number }> };
  const eml = (
    fields: { to: string[]; subject: string; html: string; files: Array<{ name: string; bytes: Buffer }> },
    id: string,
  ) =>
    Buffer.from(
      [
        `From: ${FROM}`,
        `To: ${fields.to.join(', ')}`,
        `Subject: ${fields.subject}`,
        `Message-ID: <${id}@icloud.example>`,
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="b1"',
        '',
        '--b1',
        'Content-Type: text/html; charset=utf-8',
        '',
        `<html><body>${fields.html}</body></html>`,
        ...fields.files.flatMap((f) => [
          '--b1',
          `Content-Type: application/octet-stream; name="${f.name}"`,
          `Content-Disposition: attachment; filename="${f.name}"`,
          'Content-Transfer-Encoding: base64',
          '',
          f.bytes.toString('base64'),
        ]),
        '--b1--',
        '',
      ].join('\r\n'),
      'latin1',
    );
  const writer: IcloudComposeWriter = {
    from: async () => FROM,
    uploadFile: async (f) => {
      const guid = `part-${parts.size + 1}`;
      parts.set(guid, { name: f.name, bytes: f.bytes });
      return { guid, name: f.name, datatype: f.mimeType, url: `/p/${guid}`, size: f.bytes.length };
    },
    saveDraft: async (fields, opts = {}) => {
      if (!state.signedIn) throw Object.assign(new Error('signed out'), { name: 'BrowserSignInNeededError' });
      state.saves.push(opts);
      if (opts.replaces !== undefined) drafts.delete(opts.replaces);
      const uid = next++;
      const files = state.lose ? [] : (fields.attachments ?? []).map((a) => parts.get(a.guid)!);
      drafts.set(uid, eml({ ...fields, files }, `d${uid}`));
      return { uid };
    },
    raw: async (uid) => drafts.get(uid) ?? null,
    discard: async (uid) => (drafts.delete(uid) ? 'discarded' : 'gone'),
    send: async (uid) => {
      if (!state.signedIn) return { outcome: { kind: 'not-sent', reason: 'sign-in-needed' }, sentUid: null };
      state.sends++;
      drafts.delete(uid);
      return { outcome: { kind: 'sent-confirmed' }, sentUid: 77 };
    },
    sentUid: async () => 77,
  };
  return { writer, drafts, state };
}

const materialize = async (stored: StoredMessage): Promise<RenderedEmail> => ({
  from: stored.from ?? '',
  to: stored.to,
  cc: stored.cc,
  bcc: stored.bcc,
  subject: stored.subject,
  html: stored.html,
  text: stored.text,
  semanticFingerprint: sha(Buffer.from(stored.html)),
  files: stored.files.map((f, i) => ({
    id: `s${i}`,
    name: f.name,
    mimeType: f.mimeType,
    size: f.size,
    sha256: f.sha256,
    path: `/s/${i}`,
  })),
  thread: null,
});

function provider(icloud = fakeIcloud(), fidelityVerified = true) {
  const recordObserved = vi.fn(async () => undefined);
  const port = createIcloudMailComposeProvider({
    writer: icloud.writer,
    accountAddress: 'ada@icloud.example',
    materialize,
    readFile: async () => FILE_BYTES,
    recordObserved,
    fidelityVerified,
    now: () => 1_000,
  });
  return { port, icloud, recordObserved };
}
const op = { ...fence, logicalDraftId: 'draft-1', operationId: 'op-1', localRevision: 1 };
const signal = new AbortController().signal;

describe('iCloud Mail compose provider', () => {
  it('stays unavailable until the stored-MIME fidelity check is verified', () => {
    expect(provider(fakeIcloud(), false).port.capabilities()).toMatchObject({
      newMessage: false,
      unavailableReason: expect.stringContaining('fidelity'),
    });
    expect(provider().port.capabilities()).toMatchObject({ newMessage: true, reply: true, forward: false });
  });

  it('confirms a new draft from the stored draft with exact files', async () => {
    const { port, recordObserved } = provider();
    const result = await port.saveDraft({ ...op, binding: null, expectedRevision: null, message: message() }, signal);
    expect(result.kind).toBe('saved');
    if (result.kind !== 'saved') return;
    expect(result.snapshot.binding).toEqual(icloudBinding(fence, 'ada@icloud.example', 10));
    expect(result.snapshot.message.files.map((f) => f.sha256)).toEqual([file.sha256]);
    expect(recordObserved).toHaveBeenCalledWith('op-1', null);
  });

  it('claims no save when the stored draft loses a file', async () => {
    const icloud = fakeIcloud();
    icloud.state.lose = true;
    const result = await provider(icloud).port.saveDraft(
      { ...op, binding: null, expectedRevision: null, message: message() },
      signal,
    );
    expect(result).toEqual({ kind: 'unavailable', code: 'icloud-mail-fidelity' });
  });

  it('replaces the earlier draft after a revision check, and a changed draft is a conflict', async () => {
    const { port, icloud } = provider();
    const first = await port.saveDraft({ ...op, binding: null, expectedRevision: null, message: message() }, signal);
    if (first.kind !== 'saved') throw new Error('not saved');
    const second = await port.saveDraft(
      {
        ...op,
        binding: first.snapshot.binding,
        expectedRevision: first.snapshot.revision,
        message: message({ subject: 'Plan 2' }),
      },
      signal,
    );
    expect(second.kind).toBe('saved');
    expect(icloud.state.saves.at(-1)).toMatchObject({ replaces: 10 });
    expect(icloud.drafts.has(10)).toBe(false);
    if (second.kind !== 'saved') return;
    const stale = await port.saveDraft(
      { ...op, binding: second.snapshot.binding, expectedRevision: first.snapshot.revision, message: message() },
      signal,
    );
    expect(stale.kind).toBe('conflict');
  });

  it('keeps the earlier draft when a save fails before it reaches iCloud Mail', async () => {
    const { port, icloud } = provider();
    const first = await port.saveDraft({ ...op, binding: null, expectedRevision: null, message: message() }, signal);
    if (first.kind !== 'saved') throw new Error('not saved');
    icloud.state.signedIn = false;
    const result = await port.saveDraft(
      {
        ...op,
        binding: first.snapshot.binding,
        expectedRevision: first.snapshot.revision,
        message: message({ subject: 'X' }),
      },
      signal,
    );
    expect(result).toEqual({ kind: 'unavailable', code: 'sign-in-needed' });
    expect(icloud.drafts.has(10)).toBe(true);
  });

  it('gives unknown, not unavailable, for a sign-in-needed answer to the save request itself (review 14.1, finding 11)', async () => {
    const icloud = fakeIcloud();
    // The save request reached iCloud Mail, and its answer said that the session needs a sign-in: a draft may exist.
    icloud.writer.saveDraft = async () => {
      throw Object.assign(new Error('icloud-mail-write-uncertain'), { name: 'IcloudWriteUncertainError' });
    };
    const result = await provider(icloud).port.saveDraft(
      { ...op, binding: null, expectedRevision: null, message: message() },
      signal,
    );
    expect(result).toEqual({ kind: 'unknown', operationId: 'op-1', candidate: null });
  });

  it('refuses a From that is not the iCloud Mail address', async () => {
    const result = await provider().port.saveDraft(
      { ...op, binding: null, expectedRevision: null, message: message({ from: 'other@example.com' }) },
      signal,
    );
    expect(result).toEqual({ kind: 'unavailable', code: 'icloud-mail-from-mismatch' });
  });

  it('dispatches nothing while the session needs sign-in, and sends once when it is connected', async () => {
    const { port, icloud } = provider();
    const saved = await port.saveDraft({ ...op, binding: null, expectedRevision: null, message: message() }, signal);
    if (saved.kind !== 'saved') throw new Error('not saved');
    const attempt = {
      ...op,
      attemptId: 'a1',
      authorizationId: 'z1',
      binding: saved.snapshot.binding,
      expectedRevision: saved.snapshot.revision,
      messageFingerprint: saved.snapshot.message.semanticFingerprint,
      message: saved.snapshot.message,
    };
    const uid = Number(saved.snapshot.binding.messageId);
    const original = icloud.drafts.get(uid)!;
    icloud.drafts.set(uid, Buffer.concat([Buffer.from('X-Edit: changed\r\n'), original]));
    expect(await port.dispatch(attempt, signal)).toMatchObject({ kind: 'conflict' });
    icloud.drafts.delete(uid);
    expect(await port.dispatch(attempt, signal)).toMatchObject({ kind: 'conflict' });
    expect(icloud.state.sends).toBe(0);
    icloud.drafts.set(uid, original);
    icloud.state.signedIn = false;
    expect(await port.dispatch(attempt, signal)).toEqual({ kind: 'not-sent', code: 'sign-in-needed' });
    expect(icloud.state.sends).toBe(0);
    icloud.state.signedIn = true;
    expect(await port.dispatch(attempt, signal)).toEqual({
      kind: 'sent-confirmed',
      evidence: { nativeMessageId: 'Sent Messages/77', observedAt: 1_000 },
    });
    expect(icloud.state.sends).toBe(1);
  });

  it('discards its own draft', async () => {
    const { port, icloud } = provider();
    const saved = await port.saveDraft({ ...op, binding: null, expectedRevision: null, message: message() }, signal);
    if (saved.kind !== 'saved') throw new Error('not saved');
    expect(
      await port.discardDraft(
        { ...op, binding: saved.snapshot.binding, expectedRevision: saved.snapshot.revision },
        signal,
      ),
    ).toEqual({ kind: 'discarded' });
    expect(icloud.drafts.size).toBe(0);
  });
});
