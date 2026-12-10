/** Synthetic Slack messages written only through the repository's fixture ingestion path. */
import { join } from 'node:path';
import { open } from '../../src/db/index';
import { setDefaultLevels } from '../../src/db/contacts/contactGroups';
import { setSourceEnabled } from '../../src/db/source/sourceAccounts';
import { catalogEntry, party, slackHarness, slackMessage } from '../../src/db/testing/slack';
import { slackMessageKey } from '../../src/source/contract';

export function seedSlackPriorityConversations(profileDir: string): {
  ownership: string;
  printing: string;
  acknowledgment: string;
  topicChange: string;
} {
  const db = open(join(profileDir, 'brief.db'));
  try {
    setDefaultLevels(db, { unknown: 'usual' }, 0);
    const h = slackHarness(
      [catalogEntry('DPRODUCT', 'im'), catalogEntry('DPRINT', 'im'), catalogEntry('DRELEASE', 'im')],
      db,
    );
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    const at = (daysBefore: number, secondsAfterNoon: number): string => {
      const date = new Date(noon);
      date.setDate(date.getDate() - daysBefore);
      return `${Math.floor(date.getTime() / 1000) + secondsAfterNoon}.000001`;
    };
    const send = (conversation: string, ts: string, body: string, sent = false): string => {
      h.send([slackMessage({ conversation, kind: 'im', ts, from: sent ? party('U0ME') : party('UANA', 'Ana'), body })]);
      return h.record(slackMessageKey(conversation, ts)).id;
    };
    // Each clue is outside the 14-date target window but inside its target's 168-hour history window.
    send('DPRODUCT', at(15, 1), 'The backup itinerary feature needs a product owner.');
    send('DPRINT', at(15, 2), 'Which brands support PDF printing?', true);
    send('DRELEASE', at(15, 3), 'We need to decide the next release scope.');
    const ownership = send('DPRODUCT', at(12, 1), 'Should Pro or Basic own it?');
    const printing = send('DPRINT', at(12, 2), 'Is the Orbit brand covered?');
    const acknowledgment = send('DPRINT', at(12, 3), 'Got it.');
    const topicChange = send('DRELEASE', at(12, 4), 'The meeting room changed to 4B.');
    setSourceEnabled(db, h.account, false);
    return { ownership, printing, acknowledgment, topicChange };
  } finally {
    db.close();
  }
}
