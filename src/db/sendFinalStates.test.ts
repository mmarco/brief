/**
 * The final-state sets of the send owners (add-personal-test-profiles task 6.1). Each set must name only states that
 * its table accepts, must leave out each state in which the owner can still dispatch, and must leave at least one
 * state out.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { open, type Db } from './index';
import { EMAIL_ATTEMPT_FINAL_STATES } from './email-compose/types';
import { IMESSAGE_PART_FINAL_STATES } from './imessage/imessageSendAttempts';
import { SLACK_SEND_FINAL_STATES } from './slack/slackSendAttempts';
import { WHATSAPP_OPERATION_FINAL_STATES } from './whatsapp/whatsappSendExecution';
import { TEAMS_ATTEMPT_FINAL_STATES } from './teams/store';
import { REACTION_REQUEST_FINAL_STATES } from './reactions/reactionRequests';

let dir: string;
let db: Db;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-send-final-'));
  db = open(join(dir, 'brief.db'));
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The values of `CHECK(state IN (...))` in the table's schema. */
function checkedStates(table: string): string[] {
  const sql = (db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(table) as { sql: string }).sql;
  const list = /state TEXT NOT NULL(?: DEFAULT '[^']*')? CHECK\s*\(\s*state IN \(([^)]*)\)\)/.exec(sql)?.[1];
  if (!list) throw new Error(`no state check in ${table}`);
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}

const owners: Array<{ table: string; final: readonly string[]; open: readonly string[] }> = [
  {
    table: 'email_compose_attempts',
    final: EMAIL_ATTEMPT_FINAL_STATES,
    // The states of startup repair (email-compose/recovery.ts).
    open: ['prepared', 'dispatching', 'accepted', 'unknown'],
  },
  {
    table: 'imessage_send_parts',
    final: IMESSAGE_PART_FINAL_STATES,
    open: ['prepared', 'dispatching', 'failed-before-dispatch', 'uncertain'],
  },
  {
    table: 'slack_send_attempts',
    final: SLACK_SEND_FINAL_STATES,
    open: ['prepared', 'waiting', 'dispatching', 'uncertain'],
  },
  {
    table: 'whatsapp_send_operations',
    final: WHATSAPP_OPERATION_FINAL_STATES,
    open: ['prepared', 'waiting', 'uploading', 'sending', 'uncertain'],
  },
  { table: 'teams_attempts', final: TEAMS_ATTEMPT_FINAL_STATES, open: ['pending'] },
  {
    table: 'message_reaction_requests',
    final: REACTION_REQUEST_FINAL_STATES,
    open: ['accepted', 'dispatching', 'unconfirmed'],
  },
];

describe('send owners final states', () => {
  for (const owner of owners)
    it(`${owner.table}: names only checked states and leaves out every open state`, () => {
      const states = checkedStates(owner.table);
      for (const state of owner.final) expect(states).toContain(state);
      for (const state of owner.open) {
        expect(states).toContain(state);
        expect(owner.final).not.toContain(state);
      }
      // Each checked state is either final or open: a new state needs a decision here.
      expect([...owner.final, ...owner.open].sort()).toEqual([...states].sort());
    });
});
