import type { SourcePayloads, SourceMutation } from '../../source/contract';
import { decodeNoteRow } from './notedata';
import type { SourceNoteRow } from './source-reader';

/** A NoteStore snippet is only a preview; it is never substituted for the decoded body. */
export function mapSourceNote(row: SourceNoteRow, storeEpoch: string): SourceMutation {
  if (row.deleted) return { type: 'delete', nativeKey: row.noteKey };
  const decoded = decodeNoteRow({ data: row.noteData, cryptoIv: row.cryptoIv });
  const bodyStatus = decoded.status === 'source-empty' && row.snippet.trim().length > 0 ? 'partial' : decoded.status;
  const payload: SourcePayloads['apple-notes'] = {
    source: 'apple-notes',
    nativeKey: row.noteKey,
    storeEpoch,
    accountKey: row.accountKey,
    folderKey: row.folderKey,
    folderName: row.folderName,
    folderParentKey: row.folderParentKey,
    createdAt: row.createdAt,
    modifiedAt: row.modifiedAt,
    timestamp: row.modifiedAt ?? row.createdAt,
    pinned: row.pinned,
    context: 'personal',
    title: row.title,
    body: decoded.text,
    bodyFormat: 'text',
    bodyStatus,
    preview: row.snippet,
    deepLink: `applenotes://showNote?identifier=${encodeURIComponent(row.noteKey)}`,
  };
  return { type: 'upsert', payload };
}
