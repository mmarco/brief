import { expect, it } from 'vitest';
import { createContactsFixture } from './test-fixtures';
import { AppleContactsSourceConnector } from './source-connector';
import type { NativeContacts } from './native/index';
import { fingerprint } from '../../source/fingerprint';
import { validateEnvelope } from '../../source/contract';
import type { SourceEnvelope } from '../../source/contract';

async function drain(values: AsyncIterable<SourceEnvelope>): Promise<SourceEnvelope[]> {
  const all: SourceEnvelope[] = [];
  for await (const value of values) all.push(value);
  return all;
}

const connector = (native: NativeContacts = createContactsFixture()) =>
  new AppleContactsSourceConnector({
    native,
    accountId: 'account',
    generation: 2,
    ingestionOperationId: 'operation',
    phoneRegion: 'US',
  });

it('emits one authoritative, digest-checked account snapshot after all pages', async () => {
  const values = await drain(connector().backfill());
  expect(values.map((v) => v.type)).toEqual(['snapshot-begin', 'snapshot-page', 'snapshot-complete']);
  for (const value of values)
    expect(() => validateEnvelope(value, { id: 'account', source: 'apple-contacts' })).not.toThrow();
  const [begin, page, complete] = values;
  expect(begin).toMatchObject({
    type: 'snapshot-begin',
    sequence: 0,
    policy: 'on-complete',
    scope: { kind: 'account' },
  });
  expect(page).toMatchObject({ type: 'snapshot-page', sequence: 1 });
  expect(complete).toMatchObject({ type: 'snapshot-complete', sequence: 2, pageDigests: [fingerprint(page)] });
  if (page?.type !== 'snapshot-page') throw new Error('missing page');
  expect(page.mutations).toHaveLength(5);
  expect(page.mutations.every((m) => m.payload.source === 'apple-contacts')).toBe(true);
});

it('never declares empty or changed native snapshots complete', async () => {
  const empty = createContactsFixture();
  empty.fetchBoundedSnapshot = async () => ({ cards: [], complete: true, changed: false, authorization: 'authorized' });
  await expect(drain(connector(empty).backfill())).rejects.toThrow('contacts-empty-unverified');
  const changed = createContactsFixture();
  changed.fetchBoundedSnapshot = async () => ({
    cards: [],
    complete: false,
    changed: true,
    authorization: 'authorized',
  });
  await expect(drain(connector(changed).backfill())).rejects.toThrow('contacts-authorization-incomplete');
});

it('checks cancellation and authorization before terminal authority', async () => {
  const source = createContactsFixture();
  const c = connector(source);
  const iterator = c.backfill()[Symbol.asyncIterator]();
  expect((await iterator.next()).value?.type).toBe('snapshot-begin');
  c.cancel();
  await expect(iterator.next()).rejects.toThrow('contacts-cancelled');
});

it('rejects permission revocation after a buffered page', async () => {
  const source = createContactsFixture();
  let authorization = true;
  source.getAuthStatus = () => (authorization ? 'authorized' : 'denied');
  const iterator = connector(source).backfill()[Symbol.asyncIterator]();
  expect((await iterator.next()).value?.type).toBe('snapshot-begin');
  expect((await iterator.next()).value?.type).toBe('snapshot-page');
  authorization = false;
  await expect(iterator.next()).rejects.toThrow('permission-denied');
});
