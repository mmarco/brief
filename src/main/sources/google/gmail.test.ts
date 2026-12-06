import { describe, expect, it, vi } from 'vitest';
import { open } from '../../../db/index';
import { activateGmail } from '../../../db/gmail/gmailAccounts';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { GoogleShared, type GoogleSourceBehavior } from './shared';
import { createGmailSource } from './gmail';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: true } }));
vi.mock('./group', () => ({
  gmailCredentials: () => null,
  gmailFixtureMode: () => undefined,
  googleConnection: () => ({ load: () => null }),
}));

describe('Gmail source behavior', () => {
  it('finishes only the generation whose scheduled check completed', () => {
    const db = open(':memory:');
    try {
      const shared = new GoogleShared({ db, runs: new RunSlots() } as unknown as SourceContext);
      const register = vi.spyOn(shared, 'register');
      createGmailSource(shared);
      const behavior = register.mock.calls[0]?.[1] as GoogleSourceBehavior;
      const first = activateGmail(db, 'me@example.com', 0);
      setSourceEnabled(db, first.id, false);
      const newer = activateGmail(db, 'me@example.com', 0);
      behavior.scheduled?.(shared, db, first, { state: 'completed' });
      expect(db.prepare('SELECT phase FROM gmail_cutover_state WHERE account_id=?').get(first.id)).toEqual({
        phase: 'importing',
      });
      behavior.scheduled?.(shared, db, newer, { state: 'completed' });
      expect(getSourceConnection(db, newer.id).generation).toBe(newer.generation);
      expect(db.prepare('SELECT phase FROM gmail_cutover_state WHERE account_id=?').get(first.id)).toEqual({
        phase: 'complete',
      });
    } finally {
      db.close();
    }
  });
});
