// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ToolCallBlock, argumentSummary, resultSummary } from './ToolCallBlock.js';
import type { ChatToolCall } from '../../../../shared/web/types.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const call = (over: Partial<ChatToolCall>): ChatToolCall => ({
  id: 't',
  messageId: 'a',
  seq: 3,
  name: 'get_record',
  arguments: { id: 'gmail:1' },
  status: 'ok',
  error: null,
  resultText: '{}',
  recordIds: [],
  startedAt: 0,
  finishedAt: 1,
  ...over,
});

describe('ToolCallBlock', () => {
  // complete-uat-ws05-search-drive D6 (REV-17): an explicit Drive read says where the text came from and where it went.
  it('drive read label names backend', () => {
    const read = JSON.stringify({ records: [{ id: 'drive-1', driveRead: { outcome: 'complete' } }] });
    const render = (args: Record<string, unknown>, sentTo: string | null, resultText = read) =>
      act(() =>
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(ToolCallBlock, {
              call: call({ arguments: args, resultText }),
              titleFor: () => undefined,
              hrefFor: () => undefined,
              sentTo,
            }),
          ),
        ),
      );
    const label = () => host.querySelector('.ask-tool__name')!.textContent;
    render({ ids: ['drive-1'], read_files: true }, 'claude-sonnet-5');
    expect(label()).toBe('Read from Google Drive · sent to claude-sonnet-5');
    render({ ids: ['drive-1'], read_files: true }, null);
    expect(label()).toBe('Read from Google Drive · sent to the Ask backend');
    // Review finding 10: a call that read nothing from Drive says only that it read records.
    render(
      { ids: ['drive-1'], read_files: true },
      'claude-sonnet-5',
      JSON.stringify({ records: [{ id: 'drive-1', driveRead: { outcome: 'unsupported' } }] }),
    );
    expect(label()).toBe('Read records');
    render({ ids: ['drive-1'] }, 'claude-sonnet-5');
    expect(label()).toBe('Read records');
  });

  it('shows a failed call with its error, and its arguments as text when opened', () => {
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ToolCallBlock, {
            call: call({ status: 'error', error: 'Record not found <b>x</b>' }),
            titleFor: () => undefined,
            hrefFor: () => undefined,
          }),
        ),
      ),
    );
    const block = host.querySelector('details')!;
    expect(block.dataset.status).toBe('error');
    expect(block.querySelector('summary')?.textContent).toContain('Read records');
    expect(block.querySelector('summary')?.textContent).toContain('Failed: Record not found <b>x</b>');
    expect(block.querySelector('b')).toBeNull();
    expect(block.querySelector('pre')?.textContent).toContain('"id": "gmail:1"');
  });
  it('summarizes arguments and results', () => {
    expect(
      argumentSummary({ arguments: { query: 'Lisbon', from: '2026-09-01', to: '2026-09-08', sources: ['gmail'] } }),
    ).toBe('“Lisbon” · 2026-09-01 – 2026-09-08 · gmail');
    expect(resultSummary(call({ name: 'search', resultText: JSON.stringify({ records: [{}, {}] }) }))).toBe(
      '2 records',
    );
    expect(resultSummary(call({ status: 'cancelled' }))).toBe('Stopped');
  });
  it('reports successful context and Contact results without a false zero-record label', () => {
    expect(resultSummary(call({ name: 'brief_context', resultText: JSON.stringify({ accounts: [{}, {}] }) }))).toBe(
      'Context checked · 2 sources',
    );
    expect(resultSummary(call({ name: 'find_people', resultText: JSON.stringify({ people: [{}, {}, {}] }) }))).toBe(
      '3 Contacts',
    );
    expect(
      resultSummary(call({ name: 'get_contact', resultText: JSON.stringify({ contactId: 'c1', cards: [] }) })),
    ).toBe('Contact found');
    expect(
      resultSummary(call({ name: 'list_records', resultText: JSON.stringify({ records: [], indexing: true }) })),
    ).toBe('0 records · indexing');
    expect(resultSummary(call({ name: 'search', resultText: 'bad json' }))).toBe('Completed');
  });
  it('shows exact stored result as escaped text and preserves frozen links', () => {
    const saved = call({
      name: 'search',
      arguments: { query: '<img>' },
      resultText: '{"records":[{"title":"<script>"}]}',
      recordIds: ['gmail:1'],
    });
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ToolCallBlock, {
            call: saved,
            titleFor: () => '<b>Saved</b>',
            hrefFor: () => '/ask/chat/sources/1',
          }),
        ),
      ),
    );
    expect(host.querySelector('.ask-tool__result-json')?.textContent).toBe(saved.resultText);
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('b')).toBeNull();
    expect(host.querySelector('a[href="/ask/chat/sources/1"]')?.textContent).toBe('<b>Saved</b>');
  });
  it('labels thread listings, counts and batch reads, and still reads an old single-record call (broaden-ask-tools)', () => {
    expect(
      resultSummary(call({ name: 'get_record', resultText: JSON.stringify({ id: 'gmail:1', text: 'old shape' }) })),
    ).toBe('1 record');
    expect(
      resultSummary(
        call({
          name: 'get_record',
          arguments: { ids: ['a', 'b', 'c'] },
          resultText: JSON.stringify({ records: [{}, {}], notFound: ['c'] }),
        }),
      ),
    ).toBe('2 records · 1 not found');
    expect(
      resultSummary(
        call({ name: 'list_threads', resultText: JSON.stringify({ threads: [{}, {}, {}], nextCursor: 'x' }) }),
      ),
    ).toBe('3 threads · more pages');
    expect(
      resultSummary(
        call({
          name: 'count_records',
          resultText: JSON.stringify({ total: 120, groups: [{}, {}], groupsNotShown: 5 }),
        }),
      ),
    ).toBe('120 records · 7 groups');
    expect(argumentSummary({ arguments: { ids: ['a', 'b', 'c'] } })).toBe('3 ids');
    expect(argumentSummary({ arguments: { threadId: 't:1', whole: true } })).toBe('thread scope · whole text');
    expect(argumentSummary({ arguments: { groupBy: 'contact', sources: ['gmail'] } })).toBe('gmail · by contact');
    expect(argumentSummary({ arguments: { query: 'tour lifecycle', people: false } })).toBe(
      '“tour lifecycle” · no people',
    );
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ToolCallBlock, {
            call: call({
              name: 'count_records',
              arguments: { groupBy: 'month' },
              resultText: '{"total":3,"groups":[{}],"groupsNotShown":0}',
            }),
            titleFor: () => undefined,
            hrefFor: () => undefined,
          }),
        ),
      ),
    );
    expect(host.querySelector('summary')?.textContent).toBe('Counted recordsby month3 records · 1 group');
  });
  it('does not invent zero counts for unknown historical result shapes', () => {
    for (const name of ['brief_context', 'find_people', 'calendar_range', 'list_threads', 'count_records']) {
      expect(resultSummary(call({ name, resultText: '{"legacy":"stored result"}' }))).toBe('Completed');
      expect(
        resultSummary(
          call({ name, resultText: '{"accounts":null,"people":null,"events":null,"threads":null,"groups":null}' }),
        ),
      ).toBe('Completed');
    }
  });
});

// Value: protects=activity keeps its real outcome while purged evidence reads Deleted from Brief and links nowhere;
// fails_when=a purged record's title or saved-copy link stays, or the call reads as failed; seam=none
it('reports evidence deleted from Brief beside the call’s real outcome, with no title or link for the purged record', () => {
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ToolCallBlock, {
          call: call({
            name: 'search',
            resultText: '{"records":[{"id":"gmail:1","deletedFromBrief":true},{"id":"gmail:2","snippet":"kept"}]}',
            recordIds: ['gmail:1', 'gmail:2'],
            purgedRecordIds: ['gmail:1'],
          }),
          titleFor: (id) => (id === 'gmail:1' ? 'Purged title' : 'Kept title'),
          hrefFor: (id) => `/ask/c/sources/${id}`,
        }),
      ),
    ),
  );
  const block = host.querySelector('details')!;
  expect(block.dataset.status).toBe('ok');
  expect(block.querySelector('summary')?.textContent).toContain('2 records · Deleted from Brief');
  expect(block.textContent).toContain('Deleted from Brief: evidence from 1 record');
  expect(block.textContent).not.toContain('Purged title');
  const links = [...block.querySelectorAll('a')].map((a) => a.textContent);
  expect(links).toEqual(['Kept title']);
});
