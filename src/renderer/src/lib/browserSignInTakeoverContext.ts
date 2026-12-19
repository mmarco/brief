import { createContext, useContext } from 'react';
import type { BrowserProvider } from '../../../shared/web/browserSession';

export type BrowserSignInIntent =
  | { mode: 'account'; provider: BrowserProvider }
  | { mode: 'repair'; provider: BrowserProvider | undefined; accountCount: number };

export const BrowserSignInTakeoverContext = createContext<{
  isBlocked(): boolean;
  run<T>(intent: BrowserSignInIntent, work: (requestId: string) => Promise<T>): Promise<T | undefined>;
} | null>(null);

export function useBrowserSignInTakeover() {
  return useContext(BrowserSignInTakeoverContext);
}
