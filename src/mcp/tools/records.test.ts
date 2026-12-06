import { describe, expect, it } from 'vitest';
import { CURRENT_SOURCE_STATUS } from '../../shared/web/sourceLifecycle';
import type { RagHit } from '../../shared/web/ragSearch';
import { snippetSent } from './records';

const hit = (kind: RagHit['kind']): RagHit => ({
  recordId: 'slack-record',
  accountId: 'slack-account',
  source: 'slack',
  kind,
  revision: 1,
  title: 'Ada',
  timestamp: 1,
  context: 'work',
  bodyStatus: 'ok',
  allDay: false,
  snippet: 'A short excerpt',
  score: 1,
  matchedBy: 'lexical',
  version: null,
  sourceStatus: CURRENT_SOURCE_STATUS,
});

describe('frozen snippet identity', () => {
  it('marks a Slack profile search hit as a card without adding text to its snippet', () => {
    const sent = snippetSent(hit('card'));
    expect(sent.entry.metadataLines).toEqual(['Slack profile: Ada']);
    expect(sent.entry.bodyMd).toBe('A short excerpt');
    expect(sent.sentAs).toBe('snippet');
    expect(snippetSent(hit('content')).entry.metadataLines).toEqual([]);
  });

  it('marks a Slack profile listing hit when its current record identifies it as a card', () => {
    const { kind: _kind, ...listed } = hit('card');
    expect(snippetSent(listed, undefined, true).entry.metadataLines).toEqual(['Slack profile: Ada']);
  });
});
