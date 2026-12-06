/**
 * Priority matching's state for the Priorities page's status line and for Settings › AI provider (add-inbox-priorities D3,
 * D10, fix-B): the read on mount, then each onPriorityMatchingStatus event. An event is newer than any read, so a read
 * that answers after an event is dropped. Null until the first answer, and while the read fails, even synchronously.
 */
import { useEffect, useState } from 'react';
import { brief } from '../../lib/brief.js';
import type { PriorityMatchingStatus } from '../../../../shared/web/types/priorities';

export function usePriorityMatchingStatus(): PriorityMatchingStatus | null {
  const [status, setStatus] = useState<PriorityMatchingStatus | null>(null);
  useEffect(() => {
    let live = true;
    let heard = false;
    const off = brief().onPriorityMatchingStatus?.((next) => {
      heard = true;
      setStatus(next);
    });
    void Promise.resolve()
      .then(() => brief().getPriorityMatchingStatus())
      .then(
        (next) => {
          if (live && !heard) setStatus(next);
        },
        () => undefined,
      );
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return status;
}
