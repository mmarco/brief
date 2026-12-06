/**
 * One tool call an answer made (mcp-tool-ask), collapsed by default: what the
 * model asked for and what came back. Expanded, it shows the arguments and
 * the records whose text the result carried, each linking to the saved copy.
 *
 * Arguments and record titles are model and user data: rendered as text, never
 * as HTML.
 */
import { useMemo } from 'react';
import { DrilldownLink } from '../NavigationLink.js';
import type { ChatToolCall } from '../../../../shared/web/types.js';
import { SOURCE_STATUS_LABELS } from '../SourceStatus.js';

export const TOOL_LABELS: Record<string, string> = {
  brief_context: 'Checked what is connected',
  search: 'Searched',
  get_record: 'Read records',
  list_records: 'Listed records',
  list_threads: 'Listed threads',
  count_records: 'Counted records',
  find_people: 'Looked up people',
  get_contact: 'Read a contact',
  calendar_range: 'Checked the calendar',
};

/** A short, human reading of the arguments: the query, the name, or the dates. */
export function argumentSummary(call: Pick<ChatToolCall, 'arguments'>): string {
  const a = call.arguments;
  const text = (key: string): string | null =>
    typeof a[key] === 'string' && (a[key] as string).trim() !== '' ? (a[key] as string) : null;
  const parts: string[] = [];
  const query = text('query');
  if (query !== null) parts.push(`“${query}”`);
  const range = [text('from'), text('to')].filter((v): v is string => v !== null);
  if (range.length) parts.push(range.join(' – '));
  if (Array.isArray(a['sources']) && a['sources'].length)
    parts.push((a['sources'] as unknown[]).map(String).join(', '));
  if (text('contactId')) parts.push('Contact scope');
  if (text('role')) parts.push(`role: ${text('role')}`);
  if (text('threadId')) parts.push('thread scope');
  if (text('mediaKind')) parts.push(`media: ${text('mediaKind')}`);
  if (text('groupBy')) parts.push(`by ${text('groupBy')}`);
  if (Array.isArray(a['ids']) && a['ids'].length > 1) parts.push(`${a['ids'].length} ids`);
  if (a['whole'] === true) parts.push('whole text');
  if (a['people'] === false) parts.push('no people');
  if (text('cursor')) parts.push('next page');
  return parts.join(' · ');
}

export function resultSummary(call: Pick<ChatToolCall, 'name' | 'status' | 'resultText' | 'error'>): string {
  switch (call.status) {
    case 'running':
      return 'Running…';
    case 'cancelled':
      return 'Stopped';
    case 'error':
      return call.error ? `Failed: ${call.error}` : 'Failed';
    case 'ok': {
      let data: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(call.resultText ?? '');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'Completed';
        data = parsed as Record<string, unknown>;
      } catch {
        return 'Completed';
      }
      const count = (key: string): number | null => (Array.isArray(data[key]) ? data[key].length : null);
      const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
      if (call.name === 'brief_context') {
        const n = count('accounts');
        return n === null ? 'Completed' : `Context checked · ${plural(n, 'source')}`;
      }
      if (call.name === 'find_people') {
        const n = count('people');
        return n === null
          ? 'Completed'
          : `${plural(n, 'Contact')}${data['truncated'] === true ? ' · more matches' : ''}`;
      }
      if (call.name === 'get_contact') return typeof data['contactId'] === 'string' ? 'Contact found' : 'Completed';
      if (call.name === 'get_record') {
        // A saved answer from before batches (broaden-ask-tools) holds one record's fields at the top.
        if (typeof data['id'] === 'string') return '1 record';
        const n = count('records'),
          missing = count('notFound');
        return n === null ? 'Completed' : `${plural(n, 'record')}${missing ? ` · ${missing} not found` : ''}`;
      }
      if (call.name === 'list_threads') {
        const n = count('threads');
        return n === null
          ? 'Completed'
          : `${plural(n, 'thread')}${data['indexing'] === true ? ' · indexing' : ''}${data['nextCursor'] ? ' · more pages' : ''}`;
      }
      if (call.name === 'count_records') {
        const n = count('groups');
        return typeof data['total'] !== 'number' || n === null
          ? 'Completed'
          : `${plural(data['total'], 'record')} · ${plural(n + (typeof data['groupsNotShown'] === 'number' ? data['groupsNotShown'] : 0), 'group')}`;
      }
      if (call.name === 'calendar_range') {
        const n = count('events');
        return n === null ? 'Completed' : plural(n, 'event');
      }
      if (call.name === 'search' || call.name === 'list_records') {
        const n = count('records');
        return n === null
          ? 'Completed'
          : `${plural(n, 'record')}${data['indexing'] === true ? ' · indexing' : ''}${data['nextCursor'] ? ' · more pages' : ''}`;
      }
      return 'Completed';
    }
  }
}

interface Props {
  call: ChatToolCall;
  titleFor: (contentId: string) => string | undefined;
  hrefFor: (contentId: string) => string | undefined;
  /** The model the answer's request went to, for an explicit Drive read's disclosure; null when not known. */
  sentTo?: string | null | undefined;
}

/**
 * The call's name as the activity shows it. An explicit Drive read (get_record read_files,
 * complete-uat-ws05-search-drive D6) says the text came from Google Drive and went to the answer's backend.
 */
export function toolLabel(
  call: Pick<ChatToolCall, 'name' | 'arguments' | 'resultText'>,
  sentTo: string | null = null,
): string {
  if (call.name === 'get_record' && call.arguments['read_files'] === true && readFromDrive(call.resultText))
    return `Read from Google Drive · sent to ${sentTo ?? 'the Ask backend'}`;
  return TOOL_LABELS[call.name] ?? call.name;
}

/** Whether a get_record result read a file's text from Google Drive (an outcome of complete or partial). */
function readFromDrive(resultText: string | null): boolean {
  try {
    const data: unknown = JSON.parse(resultText ?? '');
    const records = data && typeof data === 'object' ? (data as { records?: unknown }).records : undefined;
    return (
      Array.isArray(records) &&
      records.some((r) => {
        const outcome = (r as { driveRead?: { outcome?: unknown } } | null)?.driveRead?.outcome;
        return outcome === 'complete' || outcome === 'partial';
      })
    );
  } catch {
    return false;
  }
}

export function ToolCallBlock({ call, titleFor, hrefFor, sentTo = null }: Props): JSX.Element {
  const args = argumentSummary(call);
  const { name, status, resultText, error } = call;
  const purged = new Set(call.purgedRecordIds ?? []);
  const summary = useMemo(() => resultSummary({ name, status, resultText, error }), [name, status, resultText, error]);
  // The call keeps its real outcome; evidence deleted from Brief is reported beside it, never as a failure.
  const result = purged.size ? `${summary} · ${SOURCE_STATUS_LABELS['deleted-from-brief']}` : summary;
  return (
    <details
      className={`ask-tool ask-tool--${call.status}`}
      data-testid={`ask-tool-${call.seq}`}
      data-tool={call.name}
      data-status={call.status}
    >
      <summary>
        <span className="ask-tool__name">{toolLabel(call, sentTo)}</span>
        {args !== '' && <span className="ask-tool__args">{args}</span>}
        <span className="ask-tool__result">{result}</span>
      </summary>
      <pre className="ask-tool__json">{JSON.stringify(call.arguments, null, 2)}</pre>
      {purged.size > 0 && (
        <p className="ask-tool__purged" role="note" data-testid="ask-tool-purged">
          {SOURCE_STATUS_LABELS['deleted-from-brief']}: evidence from {purged.size} record
          {purged.size === 1 ? '' : 's'} in this result is no longer in Brief and is shown as unavailable.
        </p>
      )}
      {call.resultText !== null && <pre className="ask-tool__json ask-tool__result-json">{call.resultText}</pre>}
      {call.recordIds.length > 0 && (
        <ul className="ask-tool__records">
          {call.recordIds.map((id) => {
            // A purged record keeps only its opaque identity: no title and no saved-copy link.
            if (purged.has(id))
              return (
                <li key={id} data-purged="true">
                  {SOURCE_STATUS_LABELS['deleted-from-brief']}
                </li>
              );
            const href = hrefFor(id);
            const title = titleFor(id) ?? id;
            return <li key={id}>{href ? <DrilldownLink to={href}>{title}</DrilldownLink> : title}</li>;
          })}
        </ul>
      )}
    </details>
  );
}
