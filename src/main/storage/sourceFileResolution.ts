/** Shared stored-ID resolution for Reveal and Save a copy. Main-owned paths never leave here. */
import { basename } from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import type { Db } from '../../db/index';
import { getSourceConnection, phaseHidden } from '../../db/source/sourceAccounts';
import { appleMailFileJobs } from './appleMailFileStore';
import { gmailFileJobs } from './gmailFileStore';
import { outlookMailFileJobs } from './outlookMailFileStore';
import { imessageFileJobs } from './imessageFileStore';
import { whatsappFileJobs } from './whatsappFileStore';
import { slackFileJobs } from './slackFileStore';
import { namedSourceFile } from './sourceFileNaming';
import { openSourceFile, openSelectedSourceFile, type SourceFileIdentity } from './sourceFileSafety';
import type { SourceFileJobs, SourceFileJob } from './sourceFileStore';
export type FileSource = 'gmail' | 'apple-mail' | 'outlook-mail' | 'imessage' | 'whatsapp' | 'slack';
export interface ResolvedSourceFile {
  id: string;
  accountId: string;
  source: FileSource;
  path: string;
  filename: string;
  bytes: number;
  digest: string;
  identity: SourceFileIdentity;
  current: () => boolean;
  open: () => Promise<FileHandle>;
}
export async function resolveSourceFile(
  db: Db,
  filesRoot: (source: FileSource) => string,
  id: string,
): Promise<ResolvedSourceFile | null> {
  const factories = {
    'apple-mail': appleMailFileJobs,
    gmail: gmailFileJobs,
    'outlook-mail': outlookMailFileJobs,
    imessage: imessageFileJobs,
    whatsapp: whatsappFileJobs,
    slack: slackFileJobs,
  };
  for (const source of Object.keys(factories) as FileSource[]) {
    const jobs: SourceFileJobs<SourceFileJob> = factories[source](db);
    const original = jobs.snapshot(id);
    if (!original) continue;
    if (phaseHidden(getSourceConnection(db, original.account_id).phase)) throw new Error('file-account-removing');
    if (original.state !== jobs.readyState || original.byte_count === null || !original.digest)
      throw new Error('local-file-missing');
    const root = filesRoot(source),
      path = await namedSourceFile(jobs, root, id),
      row = jobs.snapshot(id);
    if (!row?.relative_path || row.state !== jobs.readyState || row.byte_count === null || !row.digest)
      throw new Error('local-file-missing');
    const generation = getSourceConnection(db, row.account_id).generation;
    const current = (): boolean => {
      const live = jobs.snapshot(id),
        connection = getSourceConnection(db, row.account_id);
      return (
        !!live &&
        !phaseHidden(connection.phase) &&
        connection.generation === generation &&
        JSON.stringify(live) === JSON.stringify(row)
      );
    };
    const checked = await openSourceFile(root, row.account_id, row.relative_path, { size: row.byte_count });
    await checked.file.close();
    if (!current()) throw new Error('file-stale');
    return {
      id,
      source,
      accountId: row.account_id,
      path,
      filename: basename(path),
      bytes: row.byte_count,
      digest: row.digest,
      identity: checked.identity,
      current,
      open: async () => {
        if (!current()) throw new Error('file-stale');
        return (await openSelectedSourceFile(path, checked.identity)).file;
      },
    };
  }
  return null;
}
