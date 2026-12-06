import { sourceAcceptanceSuite } from './testing/sourceAcceptance';
import { fixturePayload, fixtureRepository } from './testing/sourceFixture';
sourceAcceptanceSuite({
  source: 'gmail',
  repository: (db) => fixtureRepository(db),
  payload: (key) => fixturePayload(key),
});
sourceAcceptanceSuite({
  source: 'apple-contacts',
  repository: (db) => fixtureRepository(db, 'apple-contacts', 'on-complete'),
  payload: (key) => fixturePayload(key, 'apple-contacts'),
});
