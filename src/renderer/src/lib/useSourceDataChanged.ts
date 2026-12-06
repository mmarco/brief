import { brief } from './brief.js';
import { useEffect } from 'react';
import type { SourceDataChange } from '../../../shared/web/sourceDataChange';

/** Subscription exists only while its view is mounted; callers re-read on a coalesced hint. */
export function useSourceDataChanged(callback: (change: SourceDataChange) => void): void {
  useEffect(() => brief().onSourceDataChanged?.(callback), [callback]);
}
