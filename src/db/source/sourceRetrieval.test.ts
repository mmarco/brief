import { describe, it, expect } from 'vitest';
import { SOURCE_KINDS, type SourcePayload } from '../../source/contract';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import type { SourceRecord } from './sourceRecords';
import { retrievalMetadata, toRetrievalRead } from './sourceRetrieval';
const record = (p: SourcePayload, account = 'one'): SourceRecord => ({
  id: `${account}:${p.nativeKey}`,
  account_id: account,
  native_key: p.nativeKey,
  kind: p.source,
  revision: 1,
  input_hash: '',
  payload_hash: '',
  normalization_version: 1,
  state: 'live',
});

describe('sanitized retrieval boundary', () => {
  it.each(SOURCE_KINDS)('preserves %s identity and normalized unavailable body', (source) => {
    const p = {
      ...fixturePayload('native', source),
      timestamp: null,
      body: '',
      bodyStatus: 'not-downloaded' as const,
      preview: 'Preview only',
      title: '<img src=x onerror=alert(1)>',
    };
    const read = toRetrievalRead(record(p), { payload: p, normalized: normalizeContent(p) });
    expect(read.source).toBe(source);
    expect(read.metadata.source).toBe(source);
    expect(read.timestamp).toBeNull();
    expect(read.bodyStatus).toBe('not-downloaded');
    expect(read.body).toBe('');
    expect(read.preview).toBe('Preview only');
    expect(read.title).not.toContain('<img');
    expect(read).not.toHaveProperty('payload');
    expect(read).not.toHaveProperty('nativeKey');
  });
  it('keeps sender and recipients and scopes grouping by account', () => {
    const p = fixturePayload('mail', 'gmail');
    if (p.source !== 'gmail') throw Error('fixture');
    p.threadId = 'same';
    p.participants = [
      { role: 'sender', kind: 'email', value: 'a+b@example.test', name: '<b onclick=alert(1)>Sender</b>' },
      { role: 'to', kind: 'email', value: 'recipient@example.test' },
    ];
    const one = retrievalMetadata(record(p), p),
      two = retrievalMetadata(record(p, 'two'), p);
    if (one.source !== 'gmail' || two.source !== 'gmail') throw Error('shape');
    expect(one.threadKey).not.toBe(two.threadKey);
    expect(one.participants.map((x) => x.role)).toEqual(['sender', 'to']);
    expect(one.participants[0]?.value).toBe('a+b@example.test');
    expect(one.participants[0]?.name).not.toContain('<b onclick');
  });
  it('preserves self parties even without an identifier', () => {
    const p = fixturePayload('message', 'imessage');
    const m = retrievalMetadata(record(p), p);
    if (m.source !== 'imessage') throw Error('shape');
    expect(m.participants).toContainEqual({ role: 'to', kind: 'handle', value: '', name: null, self: true });
    expect(m.direction).toBe('incoming');
  });
  it.each(['apple-calendar', 'google-calendar'] as const)('preserves %s roles and time semantics', (source) => {
    const p = fixturePayload('event', source);
    if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') throw Error('fixture');
    p.allDay = true;
    p.start = { instant: null, date: '2026-09-19', timeZone: null };
    p.end = { instant: null, date: '2026-09-21', timeZone: null };
    p.participants[0]!.resource = true;
    p.participants[0]!.self = true;
    p.participants[0]!.name = '<script>name</script>';
    const m = retrievalMetadata(record(p), p, true);
    if (m.source !== 'apple-calendar' && m.source !== 'google-calendar') throw Error('shape');
    expect(m.start.instant).toBeNull();
    expect(m.end.date).toBe('2026-09-21');
    expect(m.participants[0]).toMatchObject({ role: 'organizer', self: true, resource: true });
    expect(m.participants[0]?.name).not.toContain('<script>');
    if (m.source === 'apple-calendar') expect(m.removed).toBe(true);
  });
  it('retains independent cards and excludes Google provenance', () => {
    const cards = (['apple-contacts', 'google-contacts'] as const).map((source) => {
      const p = fixturePayload('same', source);
      if (p.source !== 'apple-contacts' && p.source !== 'google-contacts') throw Error('fixture');
      p.identifiers = [
        { kind: 'phone', label: 'Home', value: '(555) 555-0100', normalizedValue: '+15555550100' },
        { kind: 'phone', label: 'Shared', value: '(555) 555-0100', normalizedValue: '+15555550100' },
      ];
      if (p.source === 'google-contacts')
        p.fields = {
          organizations: [{ name: 'Studio', title: 'Designer', metadata: { secret: 'not-searchable' } }],
          biographies: [{ value: '<img src=x onerror=alert(1)>Bio' }],
        };
      return toRetrievalRead(record(p), { payload: p, normalized: normalizeContent(p) });
    });
    for (const card of cards) {
      if (card.metadata.source !== 'apple-contacts' && card.metadata.source !== 'google-contacts') throw Error('shape');
      expect(card.metadata.identifiers).toHaveLength(2);
      expect(card).not.toHaveProperty('contactId');
    }
    expect(JSON.stringify(cards)).not.toContain('not-searchable');
    expect(JSON.stringify(cards)).not.toContain('<img');
  });
});

it('keeps a resource email distinct from a non-email resource handle', () => {
  const p = fixturePayload('room', 'apple-calendar');
  if (p.source !== 'apple-calendar') throw Error('fixture');
  p.participants[0]!.resource = true;
  let metadata = retrievalMetadata(record(p), p);
  if (metadata.source !== 'apple-calendar') throw Error('shape');
  expect(metadata.participants[0]?.kind).toBe('email');
  p.participants[0]!.address = 'urn:apple:resource:room';
  p.participants[0]!.value = 'urn:apple:resource:room';
  metadata = retrievalMetadata(record(p), p);
  if (metadata.source !== 'apple-calendar') throw Error('shape');
  expect(metadata.participants[0]?.kind).toBe('handle');
});
