import { expect, it } from 'vitest';
import { open } from '../../db';
import { seedRecord } from '../../db/rag/testing';
import { readSlackPicker } from './slackDisplay';
import type { ReaderPort } from '../workers/reader-protocol';
import type { SlackPicker } from '../../shared/web/slack';

it('reads catalog rows through the scoped port and drops them after account deletion begins', async () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'slack', 'picker');
    let release!: (rows: unknown[]) => void;
    const reads: unknown[] = [];
    const reader = {
      read: (name: string, ...args: unknown[]) => {
        reads.push([name, ...args]);
        return new Promise<unknown[]>((resolve) => {
          release = resolve;
        });
      },
    } as ReaderPort;
    const flags: unknown[] = [];
    const metadata: SlackPicker = {
      rows: [],
      windowDays: 90,
      catalog: { state: 'ready', readAt: 1, failedAt: null },
      suggestions: { state: 'ready', readAt: 1 },
    };
    const pending = readSlackPicker(
      {
        db: () => db,
        reader: () => reader,
        now: () => 100,
        picker: (_id, includeRows) => {
          flags.push(includeRows);
          return metadata;
        },
      },
      record.account_id,
    );
    await Promise.resolve();
    expect(reads).toEqual([['slackPickerRows', record.account_id, 100]]);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    release([{ conversationId: 'stale' }]);
    await expect(pending).resolves.toMatchObject({ rows: [] });
    expect(flags.every((value) => value === false)).toBe(true);
  } finally {
    db.close();
  }
});
