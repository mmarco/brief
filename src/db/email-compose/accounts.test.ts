import { afterEach, expect, it } from 'vitest';
import { open } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { setSourceEnabled } from '../source/sourceAccounts';
import { emailAccountFacts } from './accounts';

const db = open(':memory:');
afterEach(() => db.close());
it('uses the exact enabled mail account identity and refuses unrelated or retained accounts', () => {
  const gmail = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  expect(emailAccountFacts(db, gmail.account.id)).toMatchObject({
    accountId: gmail.account.id,
    provider: 'gmail',
    address: 'me@example.test',
    key: 'me@example.test',
    generation: gmail.connection.generation,
  });
  const slack = activateAccount(db, 'slack', 'workspace', null, 'unavailable');
  expect(() => emailAccountFacts(db, slack.account.id)).toThrow('email-compose-account-changed');
  setSourceEnabled(db, gmail.account.id, false);
  expect(() => emailAccountFacts(db, gmail.account.id)).toThrow('email-compose-account-changed');
});
