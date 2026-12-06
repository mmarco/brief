/**
 * The bounded upgrade's honest progress (retain-deleted-source-records, source-record-lifecycle "Upgrade preserves
 * available evidence without reconstruction"): while Brief is still converting imported records and saved Ask evidence
 * to retained versions it says so, and once it finished with items it could not convert it says how many. A finished,
 * clean upgrade shows nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { brief } from '../lib/brief.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import type { SourceVersionBackfillStatus } from '../../../shared/web/sourceLifecycle.js';

const PHASE: Readonly<Record<NonNullable<SourceVersionBackfillStatus['phase']>, string>> = Object.freeze({
  records: 'imported records',
  'context-items': 'saved Ask sources',
  'tool-calls': 'saved Ask activity',
});

/** What the note says, or null when there is nothing to disclose. Pure, for tests. */
export function upgradeNoteText(status: SourceVersionBackfillStatus): string | null {
  if (!status.complete)
    return `Brief is still updating ${status.phase ? PHASE[status.phase] : 'saved data'} to keep source versions (${status.examined.toLocaleString()} items checked so far). Until it finishes, older Ask citations are read from their earlier saved copies; Delete from Brief removes those too.`;
  if (status.skipped > 0)
    return `${status.skipped.toLocaleString()} saved ${status.skipped === 1 ? 'item' : 'items'} could not be updated to source versions and stay as they were before. Delete from Brief still removes them.`;
  return null;
}

export function SourceVersionUpgradeNote(): JSX.Element | null {
  const [status, setStatus] = useState<SourceVersionBackfillStatus | null>(null);
  const ticket = useRef(0);
  const read = useCallback((lane: 'foreground' | 'background' = 'foreground') => {
    const mine = ++ticket.current;
    void Promise.resolve()
      .then(() => (lane === 'background' ? brief('background') : brief()).sourceVersionBackfillStatus())
      .then((value) => {
        if (mine === ticket.current) setStatus(value);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    read();
    return () => {
      ticket.current++;
    };
  }, [read]);
  useSourceDataChanged(useCallback(() => read('background'), [read]));
  const text = status ? upgradeNoteText(status) : null;
  return text ? (
    <p className="settings-note" role="status" data-testid="source-version-upgrade">
      {text}
    </p>
  ) : null;
}
