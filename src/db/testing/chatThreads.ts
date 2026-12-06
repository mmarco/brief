/** Test-only held corpus. No production toggle or acquisition path imports this. */
import type { Db } from '../index';
import { seedRecord } from '../rag/testing';
import { upsertSlackCatalog } from '../slack/slackConversations';
import { catalogEntry, party, slackMessage } from './slack';
export function seedLargeChatThreads(db: Db): void {
  db.transaction(() => {
    for (let a = 0; a < 2; a++)
      for (let i = 0; i < 1000; i++) {
        const conversation = `C${i % 4}`,
          parent = `${1700000000 + i * 20}.000001`;
        let account = '';
        for (let j = 0; j < 10; j++) {
          const payload = slackMessage({
            conversation,
            ts: `${1700000000 + i * 20 + j}.000001`,
            threadTs: parent,
            replyCount: j === 0 ? 9 : 0,
            from: party('U1'),
            mentionsSelf: i % 2 === 0 && j === 4,
            body: `Thread ${i} message ${j}`,
          });
          account = seedRecord(db, 'slack', `large-${a}-${i}-${j}`, {
            accountKey: `threads-${a}`,
            edit: (p) => Object.assign(p, payload),
          }).account_id;
        }
        if (i === 0)
          upsertSlackCatalog(
            db,
            account,
            Array.from({ length: 4 }, (_, i) => catalogEntry(`C${i}`, 'channel')),
            1,
          );
        db.prepare('INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed) VALUES(?,?,?,1)').run(
          account,
          conversation,
          parent,
        );
      }
  })();
}
