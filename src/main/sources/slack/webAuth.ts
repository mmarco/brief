/**
 * macOS's sign-in sheet for the Slack browser sign-in (slack-sign-in-macos-sheet,
 * D1): a thin wrapper around the `brief-mac-web-auth-native` binding, which
 * drives ASWebAuthenticationSession. All Slack knowledge stays in signIn.ts;
 * this only opens the sheet and returns what it ended with. The callback URL
 * is a credential: callers keep it in main and never log it.
 */
import { createRequire } from 'node:module';
import { APPLE_NATIVE_BINDINGS, nativeBindingModule } from '../../../shared/node/nativeBinding.js';

export type WebAuthResult =
  | { kind: 'callback'; url: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; code: 'presentation' | 'start-refused' | 'busy' | 'unknown' };

export interface WebAuth {
  /** Opens the sheet on `url`; resolves when it hands back a `callbackScheme` URL, is cancelled, or fails. */
  start(o: {
    url: string;
    callbackScheme: string;
    prefersEphemeral: boolean;
    windowHandle?: Buffer;
  }): Promise<WebAuthResult>;
  /** Ends the open sheet, if any; its start() resolves cancelled. */
  cancel(): void;
}

/** Loads the binding; throws when it cannot. `--brief-smoke` (src/main/smokeBoot.ts) calls it directly. */
export function loadWebAuthNative(): WebAuth {
  return createRequire(import.meta.url)(nativeBindingModule(APPLE_NATIVE_BINDINGS.macWebAuth)) as WebAuth;
}

/** The sheet on macOS, or null off macOS or when the binding cannot load (the browser sign-in is then unavailable). */
export function safeLoadWebAuth(
  platform: NodeJS.Platform = process.platform,
  load = loadWebAuthNative,
): WebAuth | null {
  if (platform !== 'darwin') return null;
  try {
    return load();
  } catch {
    console.warn('[slack] the macOS sign-in sheet binding did not load (browser-unavailable)');
    return null;
  }
}
