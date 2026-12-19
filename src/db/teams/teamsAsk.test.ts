/** Ask citations of Teams messages across migration 127 (unify-teams-shared-surfaces task 3.3). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { openAt } from '../testing/openAt';
import { fillTeams126, OUTLOOK_KEY, TEAMS_ONLY_KEY } from '../testing/teams126Fixture';
import { teamsCitation, teamsCitationOfRecord } from './teamsAsk';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-teams-ask-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('resolves a citation Ask handed out before migration 127 to the same message after it', () => {
  const path = join(dir, 'brief.db');
  const before = openAt(path, 126);
  fillTeams126(before);
  const cited = before
    .prepare(
      `SELECT record_id id,account_key account,conversation,message,revision FROM teams_visible_citations
       ORDER BY record_id`,
    )
    .all() as Array<{ id: string; account: string; conversation: string; message: string; revision: number }>;
  before.close();
  expect(cited.map((row) => row.account)).toEqual(expect.arrayContaining([OUTLOOK_KEY, TEAMS_ONLY_KEY]));
  const db = open(path);
  try {
    for (const row of cited) {
      expect(teamsCitation(db, row.id), row.id).toMatchObject({
        account: row.account,
        conversation: row.conversation,
        message: row.message,
        revision: row.revision,
      });
      // Ask cites the message by the same ID again (unify-teams-shared-surfaces 7.2).
      expect(teamsCitationOfRecord(db, teamsCitation(db, row.id)!.recordId)?.id).toBe(row.id);
    }
    // A citation of a deleted message did not exist before and does not resolve after.
    expect(teamsCitation(db, 'teams:missing')).toBeNull();
  } finally {
    db.close();
  }
});
