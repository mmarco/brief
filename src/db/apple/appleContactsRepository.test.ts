import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { appleContactsRepository } from './appleContactsRepository';

sourceAcceptanceSuite({
  source: 'apple-contacts',
  repository: () => appleContactsRepository,
  payload: (key) => fixturePayload(key, 'apple-contacts'),
  snapshotScope: { kind: 'account' },
});
