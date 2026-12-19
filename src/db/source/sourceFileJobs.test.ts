/**
 * The shared file-job engine (src/db/source/sourceFileJobs.ts, task 12.1), driven
 * through each source's own descriptor over real rows: attachments are seeded
 * through each source's ingestion, so every join the job query needs exists.
 * Shared behavior is table-driven over the three descriptors; the preserved
 * per-source differences (fail/Retry states, Apple Mail's revision binding)
 * are pinned explicitly. A job whose copy is gone (fail, release, recover,
 * Retry, Cancel) carries no byte_count/digest for every source (task 14.4).
 */
import { describe, it, expect } from 'vitest';
import { setAutomaticDownloadPolicy } from '../../shared/web/messageAttachmentSize';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation, getSourceConnection } from './sourceAccounts';
import { readSourceRecords } from './sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import type { SourceEnvelope, SourcePayload, SourcePayloads } from '../../source/contract';
import { gmailRepository } from '../gmail/gmail';
import { appleMailRepository } from '../apple/appleMail';
import { imessageRepository } from '../imessage/imessage';
import type { FileJobRow, LocalFile, CleanupRow } from './sourceFileJobs';
import {
  gmailFileJob,
  gmailLocalFile,
  pendingGmailFile,
  currentGmailFile,
  claimGmailFile,
  prepareGmailFilePublication,
  finishGmailFile,
  failGmailFile,
  releaseGmailFile,
  recoverGmailFiles,
  changeGmailFile,
  markGmailFileMissing,
  gmailCleanupPage,
  finishGmailCleanup,
  markGmailBodyUnhydratable,
  type GmailFileJob,
} from '../gmail/gmailFiles';
import {
  appleMailFileJob,
  appleMailLocalFile,
  pendingAppleMailFile,
  currentAppleMailFile,
  claimAppleMailFile,
  prepareAppleMailFilePublication,
  finishAppleMailFile,
  failAppleMailFile,
  releaseAppleMailFile,
  recoverAppleMailFiles,
  changeAppleMailFile,
  markAppleMailFileMissing,
  appleMailCleanupPage,
  finishAppleMailCleanup,
  markAppleMailBodyUnhydratable,
  type AppleMailFileJob,
} from '../apple/appleMailFiles';
import {
  imessageFileJob,
  imessageLocalFile,
  pendingImessageFile,
  currentImessageFile,
  claimImessageFile,
  prepareImessageFilePublication,
  finishImessageFile,
  failImessageFile,
  releaseImessageFile,
  recoverImessageFiles,
  changeImessageFile,
  markImessageFileMissing,
  imessageCleanupPage,
  finishImessageCleanup,
  SOURCE_FILE_UNAVAILABLE,
  type ImessageFileJob,
} from '../imessage/imessageFiles';

type Kind = 'gmail' | 'apple-mail' | 'imessage';

interface Api<J extends FileJobRow> {
  job(db: Db, id: string): J | undefined;
  local(db: Db, id: string): LocalFile | undefined;
  pending(db: Db, account: string, now?: number): J | undefined;
  current(db: Db, claimed: J): boolean;
  claim(db: Db, id: string, generation: number, temp: string, path: string): J;
  preparePublication(db: Db, claimed: J, bytes: number, digest: string): void;
  finish(db: Db, claimed: J): void;
  fail(db: Db, claimed: J, code: string): void;
  release(db: Db, claimed: J): void;
  recover(db: Db, account: string): void;
  change(db: Db, id: string, action: 'retry' | 'cancel' | 'fetch'): void;
  markMissing(db: Db, id: string): void;
  cleanupPage(db: Db, account?: string): CleanupRow[];
  finishCleanup(db: Db, id: string, error?: string): void;
  markBodyUnhydratable: ((db: Db, id: string, code: string) => void) | undefined;
}

interface Harness<J extends FileJobRow> {
  label: string;
  kind: Kind;
  code: string;
  table: string;
  cleanupTable: string;
  active: string;
  done: string;
  /** The source's own failure code and the state it lands in. */
  failExtra: { code: string; state: string } | null;
  retryExtra: readonly string[];
  api: Api<J>;
}

// ---------------------------------------------------------------- seeding

interface Seeded {
  account: string;
  /** The account's two attachment ids, sorted (pending() order). */
  ids: [string, string];
  generation(): number;
  /** Re-ingest the same message with a changed title (a new record revision, same attachments). */
  retitle(title: string): void;
  reviseSize(size: number | null): void;
}

function payloadFor(kind: Kind): SourcePayload {
  switch (kind) {
    case 'gmail': {
      const p = fixturePayload('a', 'gmail') as SourcePayloads['gmail'];
      p.attachments = [1, 2].map((i) => ({
        partKey: String(i),
        attachmentId: `provider${i}`,
        filename: `f${i}.pdf`,
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 10,
        bodyFormat: null,
        charset: null,
        inlineData: null,
      }));
      return p;
    }
    case 'apple-mail': {
      const p = fixturePayload('a', 'apple-mail') as SourcePayloads['apple-mail'];
      p.attachments = [1, 2].map((i) => ({
        partKey: String(i),
        filename: `f${i}.pdf`,
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 10,
        bodyFormat: null,
        charset: null,
        locator: null,
      }));
      return p;
    }
    case 'imessage': {
      const p = fixturePayload('a', 'imessage') as SourcePayloads['imessage'];
      p.attachments = [1, 2].map((i) => ({
        key: `path:${i}`,
        filename: `~/A/${i}.heic`,
        transferName: `${i}.heic`,
        uti: 'public.heic',
        mimeType: 'image/heic',
        size: 10,
        sticker: false,
        originalPath: `/A/${i}.heic`,
        missing: false,
      }));
      return p;
    }
  }
}

function seed(db: Db, kind: Kind, accountKey: string, table: string): Seeded {
  const account = ensureSourceAccount(db, kind, accountKey).id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, 'files-test');
  const ingest = new SourceIngestion(
    db,
    { gmail: gmailRepository, 'apple-mail': appleMailRepository, imessage: imessageRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  let sequence = 0;
  const send = (payload: SourcePayload): void => {
    ingest.accept(
      {
        contractVersion: 1,
        source: kind,
        accountId: account,
        streamId: 'files-test',
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: `b${sequence}`,
        sequence,
        checkpoint: sequence,
        type: 'batch',
        terminal: false,
        mutations: [{ type: 'upsert', payload }],
      } as SourceEnvelope,
      'available',
    );
    sequence++;
  };
  send(payloadFor(kind));
  const ids = (
    db.prepare(`SELECT attachment_id id FROM ${table} WHERE account_id=? ORDER BY attachment_id`).all(account) as {
      id: string;
    }[]
  ).map((r) => r.id);
  expect(ids).toHaveLength(2);
  return {
    account,
    ids: [ids[0]!, ids[1]!],
    generation: () => getSourceConnection(db, account).generation,
    retitle: (title) => send({ ...payloadFor(kind), title }),
    reviseSize: (size) => {
      const payload = payloadFor(kind);
      if (payload.source === 'gmail' || payload.source === 'apple-mail' || payload.source === 'imessage')
        for (const attachment of payload.attachments) attachment.size = size;
      send(payload);
    },
  };
}

// ---------------------------------------------------------------- helpers

interface JobState {
  state: string;
  phase: string;
  temp_path: string | null;
  relative_path: string | null;
  byte_count: number | null;
  digest: string | null;
  error_code: string | null;
  attempts: number;
  generation: number;
  updated_at: number;
}
const rowOf = (db: Db, table: string, id: string): JobState | undefined =>
  db
    .prepare(
      `SELECT state,phase,temp_path,relative_path,byte_count,digest,error_code,attempts,generation,updated_at FROM ${table} WHERE attachment_id=?`,
    )
    .get(id) as JobState | undefined;
const queued = (db: Db, cleanupTable: string): Array<{ account_id: string; relative_path: string }> =>
  db.prepare(`SELECT account_id,relative_path FROM ${cleanupTable} ORDER BY account_id,relative_path`).all() as Array<{
    account_id: string;
    relative_path: string;
  }>;
const sortPaths = <T extends { account_id: string; relative_path: string }>(rows: T[]): T[] =>
  [...rows].sort((x, y) =>
    (x.account_id + '\0' + x.relative_path).localeCompare(y.account_id + '\0' + y.relative_path),
  );
/** Put a job directly into a state, with known bytes and an old updated_at. */
function force(db: Db, table: string, id: string, state: string, over: { relative_path?: string | null } = {}): void {
  db.prepare(
    `UPDATE ${table} SET state=?,phase='queued',relative_path=?,temp_path=NULL,byte_count=9,digest='z',error_code='old',updated_at=1 WHERE attachment_id=?`,
  ).run(state, over.relative_path === undefined ? null : over.relative_path, id);
}

// ---------------------------------------------------------------- the harnesses

const gmail: Harness<GmailFileJob> = {
  label: 'Gmail',
  kind: 'gmail',
  code: 'gmail',
  table: 'gmail_attachment_downloads',
  cleanupTable: 'gmail_file_cleanup',
  active: 'downloading',
  done: 'downloaded',
  failExtra: null,
  retryExtra: [],
  api: {
    job: gmailFileJob,
    local: gmailLocalFile,
    pending: pendingGmailFile,
    current: currentGmailFile,
    claim: claimGmailFile,
    preparePublication: prepareGmailFilePublication,
    finish: finishGmailFile,
    fail: failGmailFile,
    release: releaseGmailFile,
    recover: recoverGmailFiles,
    change: changeGmailFile,
    markMissing: markGmailFileMissing,
    cleanupPage: gmailCleanupPage,
    finishCleanup: finishGmailCleanup,
    markBodyUnhydratable: markGmailBodyUnhydratable,
  },
};
const appleMail: Harness<AppleMailFileJob> = {
  label: 'Apple Mail',
  kind: 'apple-mail',
  code: 'appleMail',
  table: 'apple_mail_attachment_downloads',
  cleanupTable: 'apple_mail_file_cleanup',
  active: 'downloading',
  done: 'downloaded',
  failExtra: { code: 'mail-file-not-downloaded', state: 'not-downloaded' },
  retryExtra: ['not-downloaded'],
  api: {
    job: appleMailFileJob,
    local: appleMailLocalFile,
    pending: pendingAppleMailFile,
    current: currentAppleMailFile,
    claim: claimAppleMailFile,
    preparePublication: prepareAppleMailFilePublication,
    finish: finishAppleMailFile,
    fail: failAppleMailFile,
    release: releaseAppleMailFile,
    recover: recoverAppleMailFiles,
    change: changeAppleMailFile,
    markMissing: markAppleMailFileMissing,
    cleanupPage: appleMailCleanupPage,
    finishCleanup: finishAppleMailCleanup,
    markBodyUnhydratable: markAppleMailBodyUnhydratable,
  },
};
const imessage: Harness<ImessageFileJob> = {
  label: 'iMessage',
  kind: 'imessage',
  code: 'imessage',
  table: 'imessage_attachment_copies',
  cleanupTable: 'imessage_file_cleanup',
  active: 'copying',
  done: 'copied',
  failExtra: { code: SOURCE_FILE_UNAVAILABLE, state: 'unavailable' },
  retryExtra: ['unavailable'],
  api: {
    job: imessageFileJob,
    local: imessageLocalFile,
    pending: pendingImessageFile,
    current: currentImessageFile,
    claim: claimImessageFile,
    preparePublication: prepareImessageFilePublication,
    finish: finishImessageFile,
    fail: failImessageFile,
    release: releaseImessageFile,
    recover: recoverImessageFiles,
    change: changeImessageFile,
    markMissing: markImessageFileMissing,
    cleanupPage: imessageCleanupPage,
    finishCleanup: finishImessageCleanup,
    markBodyUnhydratable: undefined,
  },
};

/** Every source's own failure code, so each harness checks the others' codes land in 'failed'. */
const SPECIAL_FAIL_CODES = ['mail-file-not-downloaded', SOURCE_FILE_UNAVAILABLE];
/** An item code with a fault: the engine tries such a job again by itself (make-source-imports-resilient D9). */
const ITEM_CODE = 'apple-mail-part-missing';
const HOUR = 3_600_000;

// ---------------------------------------------------------------- the shared suite

function sharedSuite<J extends FileJobRow>(h: Harness<J>): void {
  const { api, table, cleanupTable, code } = h;
  const setup = (): { db: Db; a: Seeded; b: Seeded; close(): void } => {
    const db = open(':memory:');
    const a = seed(db, h.kind, h.kind === 'apple-mail' ? 'epoch:account-a' : 'account-a@example.test', table);
    const b = seed(db, h.kind, h.kind === 'apple-mail' ? 'epoch:account-b' : 'account-b@example.test', table);
    return { db, a, b, close: () => db.close() };
  };
  const claimFor = (db: Db, s: Seeded, id: string, tag: string): J =>
    api.claim(db, id, s.generation(), `${s.account}/${tag}.tmp`, `${s.account}/${tag}`);

  describe(`${h.label} file jobs (${table})`, () => {
    it('rechecks a waiting automatic job against the current source limit', () => {
      const f = setup();
      try {
        const [small] = f.a.ids;
        f.a.reviseSize(9_999_999);
        setAutomaticDownloadPolicy({ [h.kind]: 10 });
        expect(api.pending(f.db, f.a.account)?.id).toBe(small);
        setAutomaticDownloadPolicy({ [h.kind]: 'manual' });
        expect(api.pending(f.db, f.a.account)).toBeUndefined();
        api.change(f.db, small, 'fetch');
        expect(api.pending(f.db, f.a.account)?.id).toBe(small);
      } finally {
        setAutomaticDownloadPolicy({});
        f.close();
      }
    });
    it('queues only known files below 25 MB automatically and keeps an explicit request first', () => {
      const f = setup();
      try {
        const [small, large] = f.a.ids;
        const attachmentTable =
          h.kind === 'gmail'
            ? 'gmail_attachments'
            : h.kind === 'apple-mail'
              ? 'apple_mail_attachments'
              : 'imessage_attachments';
        f.db.prepare(`UPDATE ${attachmentTable} SET declared_size=? WHERE id=?`).run(24_999_999, small);
        f.db.prepare(`UPDATE ${attachmentTable} SET declared_size=? WHERE id=?`).run(25_000_000, large);
        expect(api.pending(f.db, f.a.account)?.id).toBe(small);
        f.db.prepare(`UPDATE ${attachmentTable} SET declared_size=NULL WHERE id=?`).run(small);
        expect(api.pending(f.db, f.a.account)).toBeUndefined();
        api.change(f.db, large, 'fetch');
        f.db.prepare(`UPDATE ${attachmentTable} SET declared_size=? WHERE id=?`).run(24_999_999, small);
        expect(api.pending(f.db, f.a.account)?.id).toBe(large);
        expect(f.db.prepare(`SELECT requested_at FROM ${table} WHERE attachment_id=?`).get(large)).toMatchObject({
          requested_at: expect.any(Number),
        });
        api.change(f.db, large, 'cancel');
        expect(api.pending(f.db, f.a.account)?.id).toBe(small);
      } finally {
        f.close();
      }
    });
    it('keeps an explicit request and a cancellation when source metadata changes', () => {
      const f = setup();
      try {
        const [requested, cancelled] = f.a.ids;
        api.change(f.db, requested, 'fetch');
        api.change(f.db, cancelled, 'cancel');
        f.a.reviseSize(25_000_000);
        expect(
          f.db.prepare(`SELECT state,requested_at FROM ${table} WHERE attachment_id=?`).get(requested),
        ).toMatchObject({
          state: 'pending',
          requested_at: expect.any(Number),
        });
        expect(api.pending(f.db, f.a.account)?.id).toBe(requested);
        expect(rowOf(f.db, table, cancelled)?.state).toBe('cancelled');
      } finally {
        f.close();
      }
    });
    if (h.kind === 'gmail' || h.kind === 'apple-mail')
      it('continues automatic acquisition of body and inline mail parts with unknown size', () => {
        const f = setup();
        try {
          const [body, inline] = f.a.ids;
          const attachmentTable = h.kind === 'gmail' ? 'gmail_attachments' : 'apple_mail_attachments';
          f.db.prepare(`UPDATE ${attachmentTable} SET declared_size=NULL,body_format='html' WHERE id=?`).run(body);
          f.db
            .prepare(
              `UPDATE ${attachmentTable} SET declared_size=NULL,content_id='<part>',mime_type='application/pdf' WHERE id=?`,
            )
            .run(inline);
          expect(api.pending(f.db, f.a.account)?.id).toBe(body);
          api.change(f.db, body, 'cancel');
          expect(api.pending(f.db, f.a.account)).toBeUndefined();
          f.db.prepare(`UPDATE ${attachmentTable} SET mime_type='image/png' WHERE id=?`).run(inline);
          expect(api.pending(f.db, f.a.account)?.id).toBe(inline);
        } finally {
          f.close();
        }
      });
    it('pending → claim → preparePublication → finish reaches the done state; local() reports it', () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        expect(api.pending(f.db, f.a.account)?.id).toBe(first);
        const claimed = claimFor(f.db, f.a, first, 'one');
        expect(claimed).toMatchObject({
          id: first,
          account_id: f.a.account,
          state: h.active,
          generation: f.a.generation(),
          temp_path: `${f.a.account}/one.tmp`,
          relative_path: `${f.a.account}/one`,
        });
        expect(rowOf(f.db, table, first)).toMatchObject({
          state: h.active,
          phase: 'writing',
          attempts: 1,
          error_code: null,
        });
        expect(api.current(f.db, claimed)).toBe(true);
        expect(api.pending(f.db, f.a.account)?.id).toBe(second);

        api.preparePublication(f.db, claimed, 5, 'digest-1');
        expect(rowOf(f.db, table, first)).toMatchObject({
          state: h.active,
          phase: 'publishing',
          byte_count: 5,
          digest: 'digest-1',
        });
        api.finish(f.db, claimed);
        expect(rowOf(f.db, table, first)).toMatchObject({
          state: h.done,
          phase: 'ready',
          temp_path: null,
          relative_path: `${f.a.account}/one`,
          byte_count: 5,
          digest: 'digest-1',
        });

        const local = api.local(f.db, first);
        expect(local).toEqual({
          id: first,
          account_id: f.a.account,
          state: h.done,
          relative_path: `${f.a.account}/one`,
          byte_count: 5,
          digest: 'digest-1',
        });
        expect(Object.keys(local!).sort()).toEqual([
          'account_id',
          'byte_count',
          'digest',
          'id',
          'relative_path',
          'state',
        ]);
        expect(api.local(f.db, 'no-such-attachment')).toBeUndefined();
        expect(queued(f.db, cleanupTable)).toEqual([
          { account_id: f.a.account, relative_path: `${f.a.account}/one.tmp` },
        ]);
      } finally {
        f.close();
      }
    });

    it(`refuses a stale-generation claim and a claim of a non-pending job (${code}-file-not-pending)`, () => {
      const f = setup();
      try {
        const [id] = f.a.ids;
        expect(() => api.claim(f.db, id, f.a.generation() + 1, 't', 'p')).toThrow('stale-generation');
        expect(() => api.claim(f.db, id, f.a.generation() - 1, 't', 'p')).toThrow('stale-generation');
        expect(rowOf(f.db, table, id)).toMatchObject({
          state: 'pending',
          attempts: 0,
          temp_path: null,
          relative_path: null,
        });
        claimFor(f.db, f.a, id, 'one');
        expect(() => claimFor(f.db, f.a, id, 'two')).toThrow(`${code}-file-not-pending`);
        expect(() => api.claim(f.db, 'no-such-attachment', f.a.generation(), 't', 'p')).toThrow(
          `${code}-file-not-pending`,
        );
        for (const state of ['failed', 'cancelled', 'missing', h.done, ...h.retryExtra]) {
          force(f.db, table, id, state);
          expect(() => claimFor(f.db, f.a, id, 'x')).toThrow(`${code}-file-not-pending`);
        }
        // A disabled account refuses even its own current generation.
        const [other] = f.b.ids;
        const disabled = setSourceEnabled(f.db, f.b.account, false);
        expect(() => api.claim(f.db, other, disabled.generation, 't', 'p')).toThrow('stale-generation');
        expect(rowOf(f.db, table, other)?.state).toBe('pending');
      } finally {
        f.close();
      }
    });

    it(`throws stale-${code}-file after the account is disabled, regenerated, or the job re-claimed`, () => {
      const f = setup();
      try {
        const [id] = f.a.ids;
        // Disabled.
        let claimed = claimFor(f.db, f.a, id, 'one');
        setSourceEnabled(f.db, f.a.account, false);
        expect(api.current(f.db, claimed)).toBe(false);
        expect(() => api.preparePublication(f.db, claimed, 1, 'd')).toThrow(`stale-${code}-file`);
        expect(() => api.finish(f.db, claimed)).toThrow(`stale-${code}-file`);
        expect(rowOf(f.db, table, id)).toMatchObject({ state: h.active, phase: 'writing', byte_count: null });

        // Regenerated: enabled again, a newer generation.
        setSourceEnabled(f.db, f.a.account, true);
        expect(f.a.generation()).toBeGreaterThan(claimed.generation);
        expect(api.current(f.db, claimed)).toBe(false);
        expect(() => api.preparePublication(f.db, claimed, 1, 'd')).toThrow(`stale-${code}-file`);
        expect(() => api.finish(f.db, claimed)).toThrow(`stale-${code}-file`);
        api.recover(f.db, f.a.account);

        // Re-claimed: same generation and fingerprint, new attempt.
        claimed = claimFor(f.db, f.a, id, 'old');
        api.change(f.db, id, 'cancel');
        api.change(f.db, id, 'retry');
        const fresh = claimFor(f.db, f.a, id, 'new');
        expect(fresh.generation).toBe(claimed.generation);
        expect(api.current(f.db, claimed)).toBe(false);
        expect(() => api.preparePublication(f.db, claimed, 1, 'd')).toThrow(`stale-${code}-file`);
        expect(() => api.finish(f.db, claimed)).toThrow(`stale-${code}-file`);
        expect(api.current(f.db, fresh)).toBe(true);
        api.preparePublication(f.db, fresh, 2, 'fresh');
        expect(() => api.finish(f.db, claimed)).toThrow(`stale-${code}-file`);
        api.finish(f.db, fresh);
        expect(rowOf(f.db, table, id)).toMatchObject({
          state: h.done,
          relative_path: `${f.a.account}/new`,
          byte_count: 2,
          digest: 'fresh',
        });
      } finally {
        f.close();
      }
    });

    if (h.kind === 'apple-mail') {
      it('binds a claim to the record revision it was made from (Apple Mail only)', () => {
        const f = setup();
        try {
          const [id] = f.a.ids;
          const claimed = claimFor(f.db, f.a, id, 'one');
          f.a.retitle('changed');
          const row = rowOf(f.db, table, id);
          // The download row itself is untouched: only the revision moved.
          expect(row).toMatchObject({
            state: h.active,
            temp_path: `${f.a.account}/one.tmp`,
            relative_path: `${f.a.account}/one`,
            generation: claimed.generation,
          });
          expect(api.job(f.db, id)).toMatchObject({ revision: (claimed as unknown as AppleMailFileJob).revision + 1 });
          expect(api.current(f.db, claimed)).toBe(false);
          expect(() => api.preparePublication(f.db, claimed, 1, 'd')).toThrow('stale-appleMail-file');
          expect(() => api.finish(f.db, claimed)).toThrow('stale-appleMail-file');
        } finally {
          f.close();
        }
      });
    } else {
      it('keeps a claim current across a record revision (no revision binding)', () => {
        const f = setup();
        try {
          const [id] = f.a.ids;
          const claimed = claimFor(f.db, f.a, id, 'one');
          const before = readSourceRecords(f.db, f.a.account, ['a']).get('a')!.revision;
          f.a.retitle('changed');
          expect(readSourceRecords(f.db, f.a.account, ['a']).get('a')!.revision).toBe(before + 1);
          expect(api.current(f.db, claimed)).toBe(true);
          api.preparePublication(f.db, claimed, 1, 'd');
          api.finish(f.db, claimed);
          expect(rowOf(f.db, table, id)?.state).toBe(h.done);
        } finally {
          f.close();
        }
      });
    }

    it(`fail() queues both claimed paths and lands in 'failed'${h.failExtra ? ` (or '${h.failExtra.state}' for ${h.failExtra.code})` : ''}, with byte_count/digest cleared`, () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        const claimed = claimFor(f.db, f.a, first, 'one');
        api.preparePublication(f.db, claimed, 7, 'dg');
        api.fail(f.db, claimed, 'boom');
        // The prepared bytes describe a copy that was never published and is now queued for removal.
        expect(rowOf(f.db, table, first)).toMatchObject({
          state: 'failed',
          phase: 'queued',
          error_code: 'boom',
          temp_path: null,
          relative_path: null,
          byte_count: null,
          digest: null,
        });
        expect(queued(f.db, cleanupTable)).toEqual(
          sortPaths([
            { account_id: f.a.account, relative_path: `${f.a.account}/one` },
            { account_id: f.a.account, relative_path: `${f.a.account}/one.tmp` },
          ]),
        );

        // The source's own failure code, and every other source's code lands in 'failed'.
        for (const special of SPECIAL_FAIL_CODES) {
          api.change(f.db, first, 'retry');
          const again = claimFor(f.db, f.a, first, `again-${special}`);
          api.preparePublication(f.db, again, 3, 'x');
          api.fail(f.db, again, special);
          const expected = h.failExtra?.code === special ? h.failExtra.state : 'failed';
          expect(rowOf(f.db, table, first)).toMatchObject({
            state: expected,
            error_code: special,
            byte_count: null,
            digest: null,
          });
        }

        // A fail for a claim the job no longer holds changes nothing on the row (its own paths are still queued).
        const old = claimFor(f.db, f.a, second, 'old');
        api.change(f.db, second, 'cancel');
        api.change(f.db, second, 'retry');
        const fresh = claimFor(f.db, f.a, second, 'new');
        const before = rowOf(f.db, table, second);
        api.fail(f.db, old, 'late');
        expect(rowOf(f.db, table, second)).toEqual(before);
        expect(api.current(f.db, fresh)).toBe(true);
        expect(queued(f.db, cleanupTable).map((r) => r.relative_path)).toEqual(
          expect.arrayContaining([`${f.a.account}/old`, `${f.a.account}/old.tmp`]),
        );
      } finally {
        f.close();
      }
    });

    // Value: protects=1 file that fails for a reason of its own goes behind the waiting files and is tried again by
    // itself after the wait of D6; fails_when=the failed file stays failed for ever, or comes before a waiting file;
    // why_new=make-source-imports-resilient 16.1 (D9); seam=none
    it('puts a job that failed with an item code behind the waiting jobs, and gives it its next try after the D6 wait', () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        api.fail(f.db, claimFor(f.db, f.a, first, 'one'), ITEM_CODE);
        const failedAt = rowOf(f.db, table, first)!.updated_at;
        // The waiting job goes first, before and after the failed job's wait.
        expect(api.pending(f.db, f.a.account, failedAt)?.id).toBe(second);
        expect(api.pending(f.db, f.a.account, failedAt + HOUR)?.id).toBe(second);
        api.change(f.db, second, 'cancel');
        expect(api.pending(f.db, f.a.account, failedAt + HOUR - 1)).toBeUndefined();
        expect(api.pending(f.db, f.a.account, failedAt + HOUR)?.id).toBe(first);

        // Its next try is a claim like any other. A second failure waits 2 h.
        api.fail(f.db, claimFor(f.db, f.a, first, 'two'), ITEM_CODE);
        const again = rowOf(f.db, table, first)!;
        expect(again).toMatchObject({ state: 'failed', attempts: 2, error_code: ITEM_CODE });
        expect(api.pending(f.db, f.a.account, again.updated_at + 2 * HOUR - 1)).toBeUndefined();
        expect(api.pending(f.db, f.a.account, again.updated_at + 2 * HOUR)?.id).toBe(first);

        // A failure that is not a fault of 1 file waits for Retry, as before.
        force(f.db, table, first, 'failed');
        expect(api.pending(f.db, f.a.account, failedAt + 30 * 24 * HOUR)).toBeUndefined();
        expect(() => claimFor(f.db, f.a, first, 'x')).toThrow(`${code}-file-not-pending`);
      } finally {
        f.close();
      }
    });

    it('stops automatic item retries after four claims and permits one explicit Retry', () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        force(f.db, table, second, 'cancelled');
        for (let n = 1; n <= 4; n++) {
          api.fail(f.db, claimFor(f.db, f.a, first, `try-${n}`), ITEM_CODE);
          const failed = rowOf(f.db, table, first)!;
          expect(failed.attempts).toBe(n);
          expect(api.pending(f.db, f.a.account, failed.updated_at + 30 * 24 * HOUR)?.id === first).toBe(n < 4);
        }
        api.change(f.db, first, 'retry');
        expect(api.pending(f.db, f.a.account)?.id).toBe(first);
        api.fail(f.db, claimFor(f.db, f.a, first, 'manual'), ITEM_CODE);
        expect(api.pending(f.db, f.a.account, Date.now() + 30 * 24 * HOUR)).toBeUndefined();
        expect(rowOf(f.db, table, first)?.attempts).toBe(5);
      } finally {
        f.close();
      }
    });

    it('does not automatically repeat a failed explicit Retry', () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        force(f.db, table, second, 'cancelled');
        api.fail(f.db, claimFor(f.db, f.a, first, 'first'), ITEM_CODE);
        api.change(f.db, first, 'retry');
        api.fail(f.db, claimFor(f.db, f.a, first, 'manual'), ITEM_CODE);
        expect(api.pending(f.db, f.a.account, Date.now() + 30 * 24 * HOUR)).toBeUndefined();
      } finally {
        f.close();
      }
    });

    it('preserves the prior item failure and attempt count on release', () => {
      const f = setup();
      try {
        const [first] = f.a.ids;
        api.fail(f.db, claimFor(f.db, f.a, first, 'first'), ITEM_CODE);
        const retry = claimFor(f.db, f.a, first, 'retry');
        api.release(f.db, retry);
        expect(rowOf(f.db, table, first)).toMatchObject({ state: 'pending', attempts: 1, error_code: ITEM_CODE });
      } finally {
        f.close();
      }
    });

    it('release() returns the claim to pending with bytes cleared and paths queued; a stale release changes nothing', () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        const claimed = claimFor(f.db, f.a, first, 'one');
        api.preparePublication(f.db, claimed, 4, 'dg');
        api.release(f.db, claimed);
        expect(rowOf(f.db, table, first)).toMatchObject({
          state: 'pending',
          phase: 'queued',
          error_code: null,
          attempts: 0,
          temp_path: null,
          relative_path: null,
          byte_count: null,
          digest: null,
        });
        expect(queued(f.db, cleanupTable)).toEqual(
          sortPaths([
            { account_id: f.a.account, relative_path: `${f.a.account}/one` },
            { account_id: f.a.account, relative_path: `${f.a.account}/one.tmp` },
          ]),
        );
        expect(api.pending(f.db, f.a.account)?.id).toBe(first);

        const old = claimFor(f.db, f.a, second, 'old');
        api.release(f.db, old);
        const fresh = claimFor(f.db, f.a, second, 'new');
        api.preparePublication(f.db, fresh, 6, 'fresh');
        const before = rowOf(f.db, table, second);
        api.release(f.db, old);
        expect(rowOf(f.db, table, second)).toEqual(before);
        expect(api.current(f.db, fresh)).toBe(true);
      } finally {
        f.close();
      }
    });

    it('recover() sends every active job of the account back to pending and queues its copy; other accounts untouched', () => {
      const f = setup();
      try {
        const [first, second] = f.a.ids;
        const done = claimFor(f.db, f.a, second, 'done');
        api.preparePublication(f.db, done, 1, 'd');
        api.finish(f.db, done);
        const active = claimFor(f.db, f.a, first, 'active');
        api.preparePublication(f.db, active, 2, 'a');
        const [otherId] = f.b.ids;
        const other = claimFor(f.db, f.b, otherId, 'other');
        const otherBefore = rowOf(f.db, table, otherId);

        api.recover(f.db, f.a.account);
        expect(rowOf(f.db, table, first)).toMatchObject({
          state: 'pending',
          phase: 'queued',
          attempts: 0,
          temp_path: null,
          relative_path: null,
          byte_count: null,
          digest: null,
        });
        expect(rowOf(f.db, table, second)).toMatchObject({
          state: h.done,
          relative_path: `${f.a.account}/done`,
          byte_count: 1,
          digest: 'd',
        });
        expect(rowOf(f.db, table, otherId)).toEqual(otherBefore);
        expect(api.current(f.db, other)).toBe(true);
        expect(queued(f.db, cleanupTable)).toEqual(
          sortPaths([
            { account_id: f.a.account, relative_path: `${f.a.account}/active` },
            { account_id: f.a.account, relative_path: `${f.a.account}/active.tmp` },
            { account_id: f.a.account, relative_path: `${f.a.account}/done.tmp` },
          ]),
        );
        expect(() => api.finish(f.db, active)).toThrow(`stale-${code}-file`);
      } finally {
        f.close();
      }
    });

    it(`change('retry') accepts failed/missing/cancelled${h.retryExtra.map((s) => '/' + s).join('')} and refuses the rest`, () => {
      const f = setup();
      try {
        const [id] = f.a.ids;
        for (const state of ['failed', 'missing', 'cancelled', ...h.retryExtra]) {
          force(f.db, table, id, state, { relative_path: `${f.a.account}/${state}` });
          api.change(f.db, id, 'retry');
          expect(rowOf(f.db, table, id)).toMatchObject({
            state: 'pending',
            phase: 'queued',
            temp_path: null,
            relative_path: null,
            error_code: null,
          });
          expect(queued(f.db, cleanupTable).map((r) => r.relative_path)).toContain(`${f.a.account}/${state}`);
        }
        for (const state of ['pending', h.active, h.done]) {
          force(f.db, table, id, state);
          expect(() => api.change(f.db, id, 'retry')).toThrow(`${code}-file-not-retryable`);
          expect(rowOf(f.db, table, id)?.state).toBe(state);
        }
        expect(() => api.change(f.db, 'no-such-attachment', 'retry')).toThrow(`missing-${code}-file`);
        expect(() => api.change(f.db, 'no-such-attachment', 'cancel')).toThrow(`missing-${code}-file`);
        force(f.db, table, id, 'failed');
        setSourceEnabled(f.db, f.a.account, false);
        expect(() => api.change(f.db, id, 'retry')).toThrow('reconnect-required');
        expect(rowOf(f.db, table, id)?.state).toBe('failed');
      } finally {
        f.close();
      }
    });

    it(`change('cancel') accepts pending/${h.active} only`, () => {
      const f = setup();
      try {
        const [id, other] = f.a.ids;
        api.change(f.db, id, 'cancel');
        expect(rowOf(f.db, table, id)).toMatchObject({ state: 'cancelled', phase: 'queued' });
        const claimed = claimFor(f.db, f.a, other, 'one');
        api.change(f.db, other, 'cancel');
        expect(rowOf(f.db, table, other)).toMatchObject({ state: 'cancelled', temp_path: null, relative_path: null });
        expect(
          queued(f.db, cleanupTable)
            .map((r) => r.relative_path)
            .sort(),
        ).toEqual([`${f.a.account}/one`, `${f.a.account}/one.tmp`]);
        expect(() => api.finish(f.db, claimed)).toThrow(`stale-${code}-file`);
        for (const state of ['failed', 'missing', 'cancelled', h.done, ...h.retryExtra]) {
          force(f.db, table, id, state);
          expect(() => api.change(f.db, id, 'cancel')).toThrow(`${code}-file-not-cancellable`);
          expect(rowOf(f.db, table, id)?.state).toBe(state);
        }
      } finally {
        f.close();
      }
    });

    it('change() clears byte_count/digest and stamps updated_at: the old copy is queued for removal (task 14.4)', () => {
      const f = setup();
      try {
        const [id, other] = f.a.ids;
        force(f.db, table, id, 'failed');
        api.change(f.db, id, 'retry');
        force(f.db, table, other, 'pending');
        api.change(f.db, other, 'cancel');
        for (const changed of [id, other]) {
          const row = rowOf(f.db, table, changed)!;
          expect(row).toMatchObject({ byte_count: null, digest: null, relative_path: null });
          expect(row.updated_at).toBeGreaterThan(1);
          // What main's file actions and Content read: no size for a copy that no longer exists.
          expect(api.local(f.db, changed)).toMatchObject({ byte_count: null, digest: null });
        }
      } finally {
        f.close();
      }
    });

    it('markMissing() moves only a done job to missing', () => {
      const f = setup();
      try {
        const [id] = f.a.ids;
        for (const state of ['pending', h.active, 'failed', 'cancelled', ...h.retryExtra]) {
          force(f.db, table, id, state);
          api.markMissing(f.db, id);
          expect(rowOf(f.db, table, id)).toMatchObject({ state, error_code: 'old' });
        }
        force(f.db, table, id, h.done, { relative_path: `${f.a.account}/copy` });
        api.markMissing(f.db, id);
        // The copy is gone, so its size and digest go too (task 14.4's rule).
        expect(rowOf(f.db, table, id)).toMatchObject({
          state: 'missing',
          error_code: 'local-file-missing',
          relative_path: `${f.a.account}/copy`,
          byte_count: null,
          digest: null,
        });
      } finally {
        f.close();
      }
    });

    it('cleanupPage() pages per account and globally; finishCleanup() counts errors and deletes on success', () => {
      const f = setup();
      try {
        for (const s of [f.a, f.b]) api.release(f.db, claimFor(f.db, s, s.ids[0], 'c'));
        const all = api.cleanupPage(f.db);
        expect(all).toHaveLength(4);
        expect(all.map((r) => r.id)).toEqual([...all.map((r) => r.id)].sort());
        expect(new Set(all.map((r) => r.account_id))).toEqual(new Set([f.a.account, f.b.account]));
        const mine = api.cleanupPage(f.db, f.a.account);
        expect(mine.map((r) => r.relative_path).sort()).toEqual([`${f.a.account}/c`, `${f.a.account}/c.tmp`]);
        expect(mine.every((r) => r.account_id === f.a.account)).toBe(true);

        const target = mine[0]!;
        api.finishCleanup(f.db, target.id, 'EACCES');
        api.finishCleanup(f.db, target.id, 'EBUSY');
        expect(f.db.prepare(`SELECT attempts,error_code FROM ${cleanupTable} WHERE id=?`).get(target.id)).toEqual({
          attempts: 2,
          error_code: 'EBUSY',
        });
        expect(api.cleanupPage(f.db, f.a.account).map((r) => r.id)).toContain(target.id);
        api.finishCleanup(f.db, target.id);
        expect(f.db.prepare(`SELECT count(*) n FROM ${cleanupTable} WHERE id=?`).get(target.id)).toEqual({ n: 0 });
        expect(api.cleanupPage(f.db)).toHaveLength(3);

        // A page is at most 100 rows.
        const insert = f.db.prepare(`INSERT INTO ${cleanupTable}(id,account_id,relative_path) VALUES(?,?,?)`);
        for (let i = 0; i < 150; i++)
          insert.run(`bulk-${String(i).padStart(3, '0')}`, f.b.account, `${f.b.account}/bulk-${i}`);
        expect(api.cleanupPage(f.db)).toHaveLength(100);
        expect(api.cleanupPage(f.db, f.b.account)).toHaveLength(100);
        expect(api.cleanupPage(f.db, f.a.account)).toHaveLength(1);
      } finally {
        f.close();
      }
    });

    const markBody = api.markBodyUnhydratable;
    if (markBody) {
      it('markBodyUnhydratable() marks only a done job', () => {
        const f = setup();
        try {
          const [id] = f.a.ids;
          for (const state of ['pending', h.active, 'failed', 'missing', 'cancelled', ...h.retryExtra]) {
            force(f.db, table, id, state);
            markBody(f.db, id, 'mail-body-envelope-limit');
            expect(rowOf(f.db, table, id)).toMatchObject({ state, error_code: 'old', updated_at: 1 });
          }
          force(f.db, table, id, h.done, { relative_path: `${f.a.account}/body` });
          markBody(f.db, id, 'mail-body-envelope-limit');
          const row = rowOf(f.db, table, id)!;
          expect(row).toMatchObject({
            state: h.done,
            error_code: 'mail-body-envelope-limit',
            relative_path: `${f.a.account}/body`,
            byte_count: 9,
          });
          expect(row.updated_at).toBeGreaterThan(1);
        } finally {
          f.close();
        }
      });
    }
  });
}

sharedSuite(gmail);
sharedSuite(appleMail);
sharedSuite(imessage);
