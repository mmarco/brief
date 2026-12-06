import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { mkdtemp, open, readFile, lstat } from 'node:fs/promises';
import { createMailAutomation, mailboxPathFromUrl } from '../src/connectors/apple-mail/mail-automation';
import { parseAppleMailProbeArgs } from '../src/main/emailCompose/appleMailProbeArgs';
import { parseAppleMailMutationProbeArgs } from '../src/main/emailCompose/appleMailMutationProbeArgs';

interface OwnedProbeManifest {
  kind: 'brief-apple-mail-owned-probe';
  marker: string;
  nativeAccountId: string;
  draftsMailboxId: string;
  baselineRowIds: number[];
  stage: 'prepared' | 'created' | 'unknown' | 'retired';
  messageId: string | null;
  sourceSha256: string | null;
  nativeCode?: string | null;
  nativeDiagnostic?: string | null;
  retiredMailboxId?: string | null;
}

async function saveManifest(path: string, manifest: OwnedProbeManifest, create: boolean): Promise<void> {
  const file = await open(path, create ? 'wx' : 'r+', 0o600);
  try {
    if (!create) await file.truncate(0);
    await file.writeFile(JSON.stringify(manifest));
    await file.sync();
  } finally {
    await file.close();
  }
}

async function baselineDraftRows(nativeAccountId: string, draftsMailboxId: string): Promise<number[]> {
  mailboxPathFromUrl(nativeAccountId, draftsMailboxId);
  const [{ homedir }, { defaultMailIndexPath }, { defaultEnvelopeIndexOpener }] = await Promise.all([
    import('node:os'),
    import('../src/connectors/apple-mail/path'),
    import('../src/connectors/apple-mail/envelope-index'),
  ]);
  const db = defaultEnvelopeIndexOpener(defaultMailIndexPath(homedir()));
  try {
    const rows = db
      .prepare(
        `SELECT m.ROWID rowid FROM messages m JOIN mailboxes mb ON mb.ROWID=m.mailbox
      WHERE mb.url=? ORDER BY m.ROWID DESC LIMIT 513`,
      )
      .all(draftsMailboxId) as { rowid: number }[];
    if (rows.length > 512) throw new Error('draft-count-limit');
    return rows.map((row) => row.rowid);
  } finally {
    db.close();
  }
}

async function recentMailboxRows(nativeAccountId: string, mailboxId: string): Promise<number[]> {
  mailboxPathFromUrl(nativeAccountId, mailboxId);
  const [{ homedir }, { defaultMailIndexPath }, { defaultEnvelopeIndexOpener }] = await Promise.all([
    import('node:os'),
    import('../src/connectors/apple-mail/path'),
    import('../src/connectors/apple-mail/envelope-index'),
  ]);
  const db = defaultEnvelopeIndexOpener(defaultMailIndexPath(homedir()));
  try {
    const rows = db
      .prepare(
        `SELECT m.ROWID rowid FROM messages m JOIN mailboxes mb ON mb.ROWID=m.mailbox
      WHERE mb.url=? ORDER BY m.ROWID DESC LIMIT 16`,
      )
      .all(mailboxId) as { rowid: number }[];
    return rows.map((row) => row.rowid);
  } finally {
    db.close();
  }
}

async function runOwnedMutationProbe(argv: readonly string[]): Promise<boolean> {
  const request = parseAppleMailMutationProbeArgs(argv);
  if (!request) return false;
  let nativeDiagnostic: string | null = null;
  const automation = createMailAutomation({
    onDiagnostic: ({ exitCode, stderr }) => {
      const sanitized = stderr
        .replace(/BRIEF-OWNED-[a-f0-9-]{36}/gi, '[marker]')
        .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
        .slice(-4096);
      nativeDiagnostic = `exit=${String(exitCode)} ${sanitized}`;
    },
  });
  const account = {
    accountId: request.nativeAccountId,
    nativeAccountId: request.nativeAccountId,
    storeEpoch: 'probe-only',
    draftsMailboxId: request.draftsMailboxId,
    ...(request.kind === 'retire' || request.kind === 'recover-retirement'
      ? { trashMailboxId: request.trashMailboxId }
      : {}),
  };
  if (request.kind === 'create') {
    const marker = `BRIEF-OWNED-${randomUUID()}`;
    const directory = await mkdtemp(join(tmpdir(), 'brief-apple-mail-probe-'));
    const path = join(directory, 'manifest.json');
    const manifest: OwnedProbeManifest = {
      kind: 'brief-apple-mail-owned-probe',
      marker,
      nativeAccountId: request.nativeAccountId,
      draftsMailboxId: request.draftsMailboxId,
      baselineRowIds: await baselineDraftRows(request.nativeAccountId, request.draftsMailboxId),
      stage: 'prepared',
      messageId: null,
      sourceSha256: null,
    };
    await saveManifest(path, manifest, true);
    process.stdout.write(
      `${JSON.stringify({
        kind: 'owned-probe-prepared',
        manifestPath: path,
        baselineCount: manifest.baselineRowIds.length,
      })}\n`,
    );
    const result = await automation.runMailCommand(
      {
        kind: 'create',
        account,
        operationId: randomUUID(),
        from: request.from,
        to: [],
        cc: [],
        bcc: [],
        subject: `Brief owned native draft probe ${marker}`,
        html: `<html><body><p>${marker}</p><strong>Bold</strong></body></html>`,
        attachments: [],
        parent: null,
      },
      new AbortController().signal,
    );
    if (result.kind === 'created') {
      manifest.messageId = result.messageId;
      const observed = await automation.runMailCommand(
        { kind: 'read', account, mailboxId: result.mailboxId, messageId: result.messageId },
        new AbortController().signal,
      );
      if (
        observed.kind === 'read-evidence' &&
        observed.source.includes(marker) &&
        observed.recipientCounts.to === 0 &&
        observed.recipientCounts.cc === 0 &&
        observed.recipientCounts.bcc === 0
      ) {
        manifest.stage = 'created';
        manifest.sourceSha256 = createHash('sha256').update(observed.source).digest('hex');
      } else manifest.stage = 'unknown';
    } else manifest.stage = 'unknown';
    manifest.nativeCode = result.kind === 'unknown' || result.kind === 'unavailable' ? result.code : result.kind;
    manifest.nativeDiagnostic = nativeDiagnostic;
    await saveManifest(path, manifest, false);
    process.stdout.write(
      `${JSON.stringify({
        kind: 'owned-probe-result',
        manifestPath: path,
        stage: manifest.stage,
        messageId: manifest.messageId,
        nativeResult: result.kind,
        nativeCode: manifest.nativeCode,
      })}\n`,
    );
    if (manifest.stage !== 'created') process.exitCode = 1;
    return true;
  }
  const path = request.manifestPath;
  const parent = dirname(path);
  if (
    basename(path) !== 'manifest.json' ||
    !basename(parent).startsWith('brief-apple-mail-probe-') ||
    dirname(parent) !== tmpdir() ||
    (await lstat(path)).isSymbolicLink()
  )
    throw new Error('invalid owned manifest path');
  const manifest = JSON.parse(await readFile(path, 'utf8')) as OwnedProbeManifest;
  if (request.kind === 'recover') {
    if (
      manifest.kind !== 'brief-apple-mail-owned-probe' ||
      manifest.nativeAccountId !== request.nativeAccountId ||
      manifest.draftsMailboxId !== request.draftsMailboxId ||
      (manifest.stage !== 'prepared' && manifest.stage !== 'unknown') ||
      !/^BRIEF-OWNED-[a-f0-9-]{36}$/.test(manifest.marker) ||
      !Array.isArray(manifest.baselineRowIds) ||
      manifest.baselineRowIds.length > 512 ||
      !manifest.baselineRowIds.every(Number.isSafeInteger)
    )
      throw new Error('owned recovery manifest mismatch');
    const current = await baselineDraftRows(request.nativeAccountId, request.draftsMailboxId);
    const added = current.filter((id) => !manifest.baselineRowIds.includes(id));
    if (added.length > 8) throw new Error('too-many-new-drafts-for-bounded-recovery');
    const matches: { id: number; sourceSha256: string }[] = [];
    for (const id of added) {
      const evidence = await automation.runMailCommand(
        { kind: 'read', account, mailboxId: request.draftsMailboxId, messageId: String(id) },
        new AbortController().signal,
      );
      if (
        evidence.kind === 'read-evidence' &&
        evidence.source.includes(manifest.marker) &&
        evidence.recipientCounts.to === 0 &&
        evidence.recipientCounts.cc === 0 &&
        evidence.recipientCounts.bcc === 0
      )
        matches.push({ id, sourceSha256: createHash('sha256').update(evidence.source).digest('hex') });
    }
    if (matches.length === 1) {
      manifest.stage = 'created';
      manifest.messageId = String(matches[0]!.id);
      manifest.sourceSha256 = matches[0]!.sourceSha256;
      await saveManifest(path, manifest, false);
    }
    process.stdout.write(
      `${JSON.stringify({
        kind: 'owned-probe-recovery',
        manifestPath: path,
        stage: manifest.stage,
        addedCount: added.length,
        ownedMatchCount: matches.length,
        messageId: matches.length === 1 ? manifest.messageId : null,
        nativeCode: manifest.nativeCode ?? null,
        nativeDiagnostic: manifest.nativeDiagnostic ?? null,
      })}\n`,
    );
    if (matches.length !== 1) process.exitCode = 1;
    return true;
  }
  if (request.kind === 'recover-retirement') {
    if (
      manifest.kind !== 'brief-apple-mail-owned-probe' ||
      (manifest.stage !== 'unknown' && manifest.stage !== 'retired') ||
      manifest.nativeAccountId !== request.nativeAccountId ||
      manifest.draftsMailboxId !== request.draftsMailboxId ||
      typeof manifest.messageId !== 'string' ||
      !/^[1-9]\d{0,15}$/.test(manifest.messageId) ||
      typeof manifest.sourceSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(manifest.sourceSha256) ||
      !/^BRIEF-OWNED-[a-f0-9-]{36}$/.test(manifest.marker)
    )
      throw new Error('retirement recovery manifest mismatch');
    const draftRows = (await recentMailboxRows(request.nativeAccountId, request.draftsMailboxId)).filter(
      (id) => String(id) === manifest.messageId,
    );
    const trashRows = await recentMailboxRows(request.nativeAccountId, request.trashMailboxId);
    const matches: { mailboxId: string; id: number }[] = [];
    let markerOnlyCount = 0;
    for (const [mailboxId, ids] of [
      [request.draftsMailboxId, draftRows],
      [request.trashMailboxId, trashRows],
    ] as const) {
      for (const id of ids) {
        const evidence = await automation.runMailCommand(
          { kind: 'read', account, mailboxId, messageId: String(id) },
          new AbortController().signal,
        );
        if (
          evidence.kind !== 'read-evidence' ||
          !evidence.source.includes(manifest.marker) ||
          evidence.recipientCounts.to !== 0 ||
          evidence.recipientCounts.cc !== 0 ||
          evidence.recipientCounts.bcc !== 0
        )
          continue;
        markerOnlyCount++;
        if (createHash('sha256').update(evidence.source).digest('hex') === manifest.sourceSha256)
          matches.push({ mailboxId, id });
      }
    }
    if (matches.length === 1) {
      const match = matches[0]!;
      manifest.stage = match.mailboxId === request.trashMailboxId ? 'retired' : 'created';
      manifest.messageId = String(match.id);
      manifest.retiredMailboxId = match.mailboxId === request.trashMailboxId ? match.mailboxId : null;
      await saveManifest(path, manifest, false);
    }
    process.stdout.write(
      `${JSON.stringify({
        kind: 'owned-retirement-recovery',
        manifestPath: path,
        stage: manifest.stage,
        draftCandidateCount: draftRows.length,
        trashCandidateCount: trashRows.length,
        markerOnlyCount,
        exactMatchCount: matches.length,
        messageId: matches.length === 1 ? manifest.messageId : null,
        mailboxId: matches.length === 1 ? matches[0]!.mailboxId : null,
      })}\n`,
    );
    if (matches.length !== 1) process.exitCode = 1;
    return true;
  }
  if (
    manifest.kind !== 'brief-apple-mail-owned-probe' ||
    manifest.stage !== 'created' ||
    manifest.nativeAccountId !== request.nativeAccountId ||
    manifest.draftsMailboxId !== request.draftsMailboxId ||
    manifest.messageId !== request.messageId ||
    !/^BRIEF-OWNED-[a-f0-9-]{36}$/.test(manifest.marker) ||
    typeof manifest.sourceSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(manifest.sourceSha256)
  )
    throw new Error('owned manifest binding mismatch');
  const observed = await automation.runMailCommand(
    { kind: 'read', account, mailboxId: request.draftsMailboxId, messageId: request.messageId },
    new AbortController().signal,
  );
  if (
    observed.kind !== 'read-evidence' ||
    !observed.source.includes(manifest.marker) ||
    createHash('sha256').update(observed.source).digest('hex') !== manifest.sourceSha256
  )
    throw new Error('owned draft evidence changed; preserve draft');
  const moved = await automation.runMailCommand(
    {
      kind: 'retire',
      account,
      operationId: randomUUID(),
      mailboxId: request.draftsMailboxId,
      messageId: request.messageId,
    },
    new AbortController().signal,
  );
  if (moved.kind !== 'moved') {
    manifest.stage = 'unknown';
    await saveManifest(path, manifest, false);
    throw new Error(
      `owned draft retirement uncertain: ${'code' in moved ? moved.code : moved.kind}; ${nativeDiagnostic ?? 'no child diagnostic'}`,
    );
  }
  const inTrash = await automation.runMailCommand(
    { kind: 'read', account, mailboxId: moved.mailboxId, messageId: moved.messageId },
    new AbortController().signal,
  );
  manifest.stage =
    inTrash.kind === 'read-evidence' &&
    inTrash.source.includes(manifest.marker) &&
    createHash('sha256').update(inTrash.source).digest('hex') === manifest.sourceSha256
      ? 'retired'
      : 'unknown';
  manifest.messageId = moved.messageId;
  manifest.retiredMailboxId = moved.mailboxId;
  await saveManifest(path, manifest, false);
  process.stdout.write(
    `${JSON.stringify({
      kind: 'owned-probe-retirement',
      manifestPath: path,
      stage: manifest.stage,
      messageId: manifest.messageId,
    })}\n`,
  );
  if (manifest.stage !== 'retired') process.exitCode = 1;
  return true;
}

async function main(): Promise<void> {
  if (await runOwnedMutationProbe(process.argv.slice(2))) return;
  const { command, listAccounts, draftIdCrosswalk } = parseAppleMailProbeArgs(process.argv.slice(2));
  if (listAccounts) {
    const [{ homedir }, { defaultMailIndexPath }, { defaultEnvelopeIndexOpener }, { discoverMailAccounts }] =
      await Promise.all([
        import('node:os'),
        import('../src/connectors/apple-mail/path'),
        import('../src/connectors/apple-mail/envelope-index'),
        import('../src/connectors/apple-mail/source-reader'),
      ]);
    const db = defaultEnvelopeIndexOpener(defaultMailIndexPath(homedir()));
    try {
      const accounts = discoverMailAccounts(db);
      if (accounts.length > 64) throw new Error('account-count-limit');
      process.stdout.write(`${JSON.stringify({ kind: 'envelope-accounts', accounts: accounts.sort() })}\n`);
    } finally {
      db.close();
    }
    return;
  }
  if (!command) throw new Error('probe-command-unavailable');
  if (draftIdCrosswalk) {
    const [{ homedir }, { defaultMailIndexPath }, { defaultEnvelopeIndexOpener }] = await Promise.all([
      import('node:os'),
      import('../src/connectors/apple-mail/path'),
      import('../src/connectors/apple-mail/envelope-index'),
    ]);
    const db = defaultEnvelopeIndexOpener(defaultMailIndexPath(homedir()));
    try {
      const urls = db.prepare('SELECT DISTINCT url FROM mailboxes LIMIT 4097').all() as { url: string }[];
      if (urls.length > 4096) throw new Error('mailbox-count-limit');
      const draftUrls = urls.filter(({ url }) => {
        try {
          const path = mailboxPathFromUrl(command.account.nativeAccountId, url);
          return path.at(-1) === 'Drafts';
        } catch {
          return false;
        }
      });
      if (draftUrls.length !== 1) throw new Error('draft-mailbox-ambiguous');
      const mailboxUrl = draftUrls[0]!.url;
      const rows = db
        .prepare(
          `SELECT m.ROWID rowid, CAST(m.message_id AS TEXT) message_id
        FROM messages m JOIN mailboxes mb ON mb.ROWID=m.mailbox
        WHERE mb.url=? ORDER BY m.ROWID DESC LIMIT 8`,
        )
        .all(mailboxUrl) as { rowid: number; message_id: string }[];
      const native = createMailAutomation();
      const evidence = [];
      for (const row of rows) {
        const candidates = [...new Set([String(row.rowid), row.message_id])].filter((id) => /^[1-9]\d{0,15}$/.test(id));
        const scriptingMessageIds: string[] = [];
        for (const messageId of candidates) {
          const result = await native.runMailCommand(
            { kind: 'probe-message', account: command.account, mailboxId: mailboxUrl, messageId },
            new AbortController().signal,
          );
          if (result.kind === 'message-probe') scriptingMessageIds.push(result.messageId);
        }
        evidence.push({ rowid: row.rowid, message_id: row.message_id, mailboxUrl, scriptingMessageIds });
      }
      process.stdout.write(
        `${JSON.stringify({
          kind: 'draft-id-crosswalk',
          nativeAccountId: command.account.nativeAccountId,
          evidence,
        })}\n`,
      );
      return;
    } finally {
      db.close();
    }
  }
  const result = await createMailAutomation().runMailCommand(command, new AbortController().signal);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.kind !== 'crosswalk' && result.kind !== 'message-probe') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'probe-failed'}\n`);
    process.exitCode = 1;
  });
}
