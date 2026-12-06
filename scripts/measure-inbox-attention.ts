/** Repeatable owned-profile read measurement: node node_modules/vite-node/vite-node.mjs scripts/measure-inbox-attention.ts */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { open } from '../src/db/index';
import { seedRecord } from '../src/db/rag/testing';
import { createContact } from '../src/db/contacts/contactShares';
import { setContactAttention } from '../src/db/contacts/contactProfiles';
import {
  attentionSql,
  attentionParams,
  inboxAttentionCounts,
  setMessageAttention,
} from '../src/db/inbox/inboxAttention';
import { listInboxFeed } from '../src/db/inbox/inboxFeed';
const root = mkdtempSync(join(tmpdir(), 'brief-attention-measure-')),
  db = open(join(root, 'brief.db'));
try {
  const contact = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'handle', value: 'slack:T0FIXTURE:U1ANA', placement: 'move' }] },
    1,
  );
  setContactAttention(db, contact, 'always', 2);
  setMessageAttention(db, 'broadcasts', 'all', 'priorities');
  let account = '';
  db.transaction(() => {
    for (let n = 0; n < 10000; n++) {
      const r = seedRecord(db, 'slack', `large-${n}`, {
        edit: (p) => {
          if (p.source === 'slack' && p.type === 'message') {
            p.conversation.kind = 'channel';
            p.ts = `${1700000000 + n}.000100`;
            p.nativeKey = `message:D1:${p.ts}`;
            p.timestamp = n;
            p.mentionsSelf = n % 997 === 0;
          }
        },
      });
      account = r.account_id;
      db.prepare(
        `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation,identity_kind,identity_value)
    VALUES(?,0,'sender','handle','slack:T0FIXTURE:U1ANA','slack:T0FIXTURE:U1ANA','work',1,0,'handle','slack:T0FIXTURE:U1ANA')`,
      ).run(r.id);
      db.prepare(
        `INSERT INTO slack_chat_mentions SELECT record_id,account_id,conversation_id,ts,1,'',CASE WHEN timestamp%997=0 THEN 0 ELSE 1 END,1,1 FROM slack_messages WHERE record_id=?`,
      ).run(r.id);
    }
  })();
  // A Never broadcast leaves only 11 sparse attention matches, even on a late page.
  setMessageAttention(db, 'broadcasts', 'all', 'never');
  const sql = attentionSql(db, 'slack'),
    params = { account, ...attentionParams(db) };
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT m.record_id FROM slack_messages m WHERE m.account_id=@account AND ${sql.candidate} AND NOT ${sql.muted} ORDER BY timestamp DESC,record_id DESC LIMIT 50`,
    )
    .all(params);
  const timings: Array<{ operation: string; ms: number }> = [];
  for (let n = 0; n < 3; n++) {
    let start = performance.now();
    const counts = inboxAttentionCounts(db);
    timings.push({ operation: 'exact counts', ms: performance.now() - start });
    if (counts[0]?.count !== 11 || counts[0]?.muted !== 9989) throw Error('wrong exact count');
    start = performance.now();
    const page = listInboxFeed(db, { mode: 'prioritized', limit: 50 });
    timings.push({ operation: 'sparse first page + reasons', ms: performance.now() - start });
    if (page.rows.length !== 11) throw Error('filter did not precede limit');
  }
  const report = JSON.stringify({ rows: 10000, attention: 11, muted: 9989, timings, plan }, null, 2);
  writeFileSync(join(process.cwd(), 'docs/validation/inbox-attention-measurements.json'), report + '\n');
  process.stdout.write(JSON.stringify({ rows: 10000, attention: 11, muted: 9989, timings }, null, 2) + '\n');
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true });
}
