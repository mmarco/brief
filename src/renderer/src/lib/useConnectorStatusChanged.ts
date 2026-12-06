import { brief } from './brief.js';
import { useEffect } from 'react';

/** While mounted, calls back when main reports a connector status change (src/main/connectorStatusNotifier.ts). */
export function useConnectorStatusChanged(callback: () => void): void {
  useEffect(() => brief().onConnectorStatusChanged?.(callback), [callback]);
}
