/**
 * Preview on this week (restructure-people-three-tabs D7): what the current rules do to the held incoming messages
 * of the last 7 days. It reads after the board paints and again after each saved change (`version`); messages whose
 * section changed show first with the section they had. Real held records only.
 */
import { useEffect, useRef, useState } from 'react';
import type { AttentionBucket, AttentionPreview, AttentionPreviewItem } from '../../../../shared/web/attention';
import { brief } from '../../lib/brief.js';
import { Button } from '../ui/button.js';
import { movedSummary, previewDiff, type PreviewDiff } from './attentionPreviewDiff.js';

const TILE_LABELS: Record<AttentionBucket, string> = {
  attention: 'Attention',
  'caught-up': 'For your information',
  muted: 'Muted',
};
const BUCKETS: readonly AttentionBucket[] = ['attention', 'caught-up', 'muted'];

export function AttentionPreviewRail({
  version,
  marks,
  onMoved,
}: {
  /** Bumped after each saved change; the rail reads again and reports what moved. */
  version: number;
  /** False after Undo: the rail reads again and marks nothing as changed. */
  marks: boolean;
  onMoved(moved: { count: number; to: AttentionBucket | null; minimum: boolean }): void;
}): JSX.Element {
  const [preview, setPreview] = useState<AttentionPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState<{ diff: PreviewDiff; items: AttentionPreviewItem[] } | null>(null);
  const [all, setAll] = useState<{ items: AttentionPreviewItem[]; nextCursor: string | null } | null>(null);
  const [retry, setRetry] = useState(0);
  // The sections before the latest saved change. The first read of a visit is the first baseline.
  const baseline = useRef<AttentionPreview['buckets'] | null>(null);
  const seen = useRef(-1);
  const moved = useRef(onMoved);
  moved.current = onMoved;
  const marking = useRef(marks);
  marking.current = marks;
  useEffect(() => {
    let live = true;
    const afterChange = seen.current !== -1 && seen.current !== version;
    seen.current = version;
    void (async () => {
      const next = await brief(afterChange ? 'background' : 'foreground').attentionPreview({ limit: 3 });
      let marked: { diff: PreviewDiff; items: AttentionPreviewItem[] } | null = null;
      if (afterChange && baseline.current && marking.current) {
        const diff = previewDiff(baseline.current, next.buckets);
        const ids = diff.changed.slice(0, 50).map((entry) => entry.id);
        const rows = ids.length ? (await brief('background').attentionPreview({ limit: 50, ids })).items : [];
        marked = diff.changed.length ? { diff, items: rows } : null;
        if (live) moved.current(movedSummary(diff, next.capped));
      }
      return { next, marked };
    })().then(
      ({ next, marked }) => {
        if (!live) return;
        baseline.current = next.buckets;
        setPreview(next);
        setChanged(marked);
        setAll(null);
        setFailed(false);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [version, retry]);
  const total = preview ? BUCKETS.reduce((sum, bucket) => sum + preview.counts[bucket], 0) : 0;
  const showAll = (cursor?: string): void => {
    void brief()
      .attentionPreview(cursor ? { limit: 50, cursor } : { limit: 50 })
      .then(
        (page) =>
          setAll((current) => ({
            items: cursor && current ? [...current.items, ...page.items] : page.items,
            nextCursor: page.nextCursor,
          })),
        () => setFailed(true),
      );
  };
  const was = new Map(changed?.diff.changed.map((entry) => [entry.id, entry.was]) ?? []);
  const changedIds = new Set(changed?.items.map((item) => item.id) ?? []);
  const rows = [
    ...(changed?.items ?? []),
    ...(all?.items ?? preview?.items ?? []).filter((item) => !changedIds.has(item.id)),
  ];
  return (
    <aside className="brief-preview" aria-label="Preview on this week" data-testid="attention-preview">
      <header className="brief-preview__header">
        <h2 className="brief-preview__title">Preview on this week</h2>
        {preview ? (
          <span className="brief-preview__total" data-testid="attention-preview-total">
            {total.toLocaleString()} {total === 1 ? 'message' : 'messages'}
          </span>
        ) : null}
      </header>
      {failed ? (
        <p role="alert" className="brief-preview__note">
          Preview unavailable.{' '}
          <Button variant="ghost" size="compact" onClick={() => setRetry((n) => n + 1)}>
            Retry
          </Button>
        </p>
      ) : !preview ? (
        <p role="status" className="brief-preview__note">
          Loading the preview…
        </p>
      ) : (
        <>
          <dl className="brief-preview__tiles">
            {BUCKETS.map((bucket) => (
              <div key={bucket} className="brief-preview__tile" data-preview-tile={bucket}>
                <dd>{preview.counts[bucket].toLocaleString()}</dd>
                <dt>{TILE_LABELS[bucket]}</dt>
              </div>
            ))}
          </dl>
          {total === 0 ? (
            <p className="brief-preview__note">No messages from this week.</p>
          ) : (
            <ul className="brief-preview__rows" aria-label="Messages from this week">
              {rows.map((item) => (
                <li
                  key={item.id}
                  className={was.has(item.id) ? 'brief-preview__row brief-preview__row--changed' : 'brief-preview__row'}
                  data-preview-row={item.id}
                >
                  <span className="brief-preview__sender">{item.senderName || 'Unknown sender'}</span>
                  <span className="brief-preview__tag" data-bucket={item.bucket}>
                    {TILE_LABELS[item.bucket]}
                  </span>
                  <span className="brief-preview__snippet">{item.snippet}</span>
                  {was.has(item.id) ? (
                    <span className="brief-preview__was">Was {TILE_LABELS[was.get(item.id)!]}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {!all && preview.nextCursor ? (
            <Button variant="ghost" size="compact" onClick={() => showAll()} data-testid="attention-preview-all">
              Show all {total.toLocaleString()}
            </Button>
          ) : all?.nextCursor ? (
            <Button variant="ghost" size="compact" onClick={() => showAll(all.nextCursor!)}>
              Show 50 more
            </Button>
          ) : null}
          {preview.capped ? <p className="brief-preview__note">Only the newest messages are compared.</p> : null}
        </>
      )}
    </aside>
  );
}
