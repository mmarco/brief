/**
 * Unread's Mark all read (consolidate-inbox-filters "Unread offers Mark all read for the current source choice").
 * Main fixes the record set when it starts (D9), so a message that arrives later stays unread; the job saves only
 * Brief's local read choices. Its progress, a cancel and a partial outcome are reported from the job itself, as
 * `onInboxLocalChanged` carries it. The Unread count and list re-read when the job settles (the count store and the
 * list pages do that), so nothing here pends a count. A refused start marks nothing and offers Retry, which is a new
 * invocation under the current choice; messages already read are skipped.
 */
import { useEffect, useRef, useState } from 'react';
import type { ChatReadJob } from '../../../../shared/web/chat';
import type { InboxSourceChoice } from '../../../../shared/web/inboxConversations';
import { brief } from '../../lib/brief.js';
import { Button } from '../ui/button';

const moving = (job: ChatReadJob | null): boolean => job?.state === 'preparing' || job?.state === 'running';
const n = (value: number): string => value.toLocaleString();
type Problem = 'start' | 'changed' | 'cancel' | 'gone';

/** What the job says, by state; a stopped job (failed or paused) is an alert instead. */
function progressText(job: ChatReadJob): string {
  const marked = job.processed - job.skipped;
  switch (job.state) {
    case 'preparing':
    case 'running':
      return `Marking read in Brief: ${n(job.processed)} of ${n(job.total)}.`;
    case 'cancelled':
      return `Stopped. ${n(marked)} of ${n(job.total)} marked read in Brief.`;
    case 'complete':
      return job.skipped
        ? `Marked ${n(marked)} read in Brief. ${n(job.skipped)} were not marked because they changed or were removed.`
        : `Marked ${n(marked)} read in Brief.`;
    case 'failed':
    case 'paused':
      return '';
  }
}

export function InboxMarkAllRead({
  choice,
  disabled,
  onStart,
}: {
  choice: InboxSourceChoice;
  /** The Unread count under the choice is pending or zero: no trigger is offered (a job already shown stays). */
  disabled: boolean;
  /** The user started a job: an explicit read of the whole list, so the list lets go of the rows it held. */
  onStart?: (() => void) | undefined;
}): JSX.Element {
  const [job, setJob] = useState<ChatReadJob | null>(null),
    [starting, setStarting] = useState(false),
    [problem, setProblem] = useState<Problem | null>(null);
  // The job this control follows; reports for any other job are ignored.
  const current = useRef<string | null>(null),
    // Main announces each report as it answers the start, so a report can arrive before the reply names its job.
    early = useRef(new Map<string, ChatReadJob>()),
    awaiting = useRef(false),
    attempt = useRef(0),
    sequence = useRef(0);

  useEffect(() => {
    const off = brief().onInboxLocalChanged((change) => {
      if (change.sequence <= sequence.current) return;
      sequence.current = change.sequence;
      const report = change.readJob;
      if (change.kind !== 'inbox-mark-all-read' || !report) return;
      if (report.id === current.current) {
        setJob(report);
        if (!moving(report)) setProblem((previous) => (previous === 'cancel' ? null : previous));
      } else if (awaiting.current) early.current.set(report.id, report);
    });
    return () => {
      off();
      // A start still in flight settles into nothing once this control is gone.
      attempt.current += 1;
    };
  }, []);

  const start = async (): Promise<void> => {
    // At the click, not the reply: the job's changes may re-read the list before main answers the start.
    onStart?.();
    const mine = ++attempt.current;
    current.current = null;
    early.current.clear();
    awaiting.current = true;
    setJob(null);
    setProblem(null);
    setStarting(true);
    try {
      const accepted = await brief().startInboxMarkAllRead({ choice });
      if (mine !== attempt.current) return;
      current.current = accepted.id;
      setJob(early.current.get(accepted.id) ?? accepted);
    } catch (error) {
      if (mine !== attempt.current) return;
      // 5.1's retryable refusal: the snapshot changed while it was read, so no job started and nothing was marked.
      setProblem(error instanceof Error && error.message.includes('inbox-changed-retry') ? 'changed' : 'start');
    } finally {
      if (mine === attempt.current) {
        awaiting.current = false;
        early.current.clear();
        setStarting(false);
      }
    }
  };
  const cancel = async (id: string): Promise<void> => {
    try {
      const report = await brief().cancelInboxMarkAllRead({ jobId: id });
      if (report.id === current.current) setJob(report);
    } catch (error) {
      if (id !== current.current) return;
      // The job no longer exists (swept, or removed with its account): it cannot be running, so the control lets go
      // of it and the trigger returns. Any other refusal leaves the job as last reported.
      if (error instanceof Error && error.message.includes('inbox-read-job-missing')) {
        current.current = null;
        setJob(null);
        setProblem('gone');
      } else setProblem('cancel');
    }
  };

  const stopped = job?.state === 'failed' || job?.state === 'paused';
  const alert =
    problem === 'changed'
      ? 'The Inbox changed while Mark all read was preparing, so nothing was marked.'
      : problem === 'start'
        ? 'Could not start Mark all read. Nothing was marked.'
        : problem === 'cancel'
          ? 'Could not stop Mark all read.'
          : problem === 'gone'
            ? 'Mark all read is no longer running.'
            : stopped
              ? `Mark all read stopped after ${n(job.processed)} of ${n(job.total)}. ${n(
                  job.total - (job.processed - job.skipped),
                )} were not marked read.`
              : null;
  const retry = problem === 'changed' || problem === 'start' || stopped;
  return (
    <div className="brief-inbox__mark-all" data-testid="inbox-mark-all-read">
      {disabled ? null : (
        <Button
          variant="secondary"
          size="compact"
          title="Includes unread messages outside the date range."
          disabled={starting || moving(job)}
          onClick={() => void start()}
        >
          Mark all read
        </Button>
      )}
      <span role="status">{starting ? 'Preparing Mark all read…' : job ? progressText(job) : ''}</span>
      {job && moving(job) ? (
        <Button variant="ghost" size="compact" onClick={() => void cancel(job.id)}>
          Cancel
        </Button>
      ) : null}
      {alert ? (
        <span role="alert" className="brief-inbox__mark-all-alert">
          {alert}
          {retry ? (
            <>
              {' '}
              <Button variant="ghost" size="compact" onClick={() => void start()}>
                Retry
              </Button>
            </>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
