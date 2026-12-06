/**
 * Main's refusal of a question whose selected cloud backend has no key (complete-uat-ws06-ask-sessions D2, REV-24),
 * as the window shows it: the shared copy plus a link to Settings › AI provider. Electron wraps a handler's error as
 * "Error invoking remote method '…': <Name>: <code>", so the code is read from the end of the message, as the other
 * refusal maps do.
 */
import {
  ASK_KEY_MISSING_FORMER_TEXTS,
  ASK_KEY_MISSING_LEGACY_TEXT,
  ASK_KEY_MISSING_TEXT,
  missingKeyOf,
} from '../../../shared/web/askBackends.js';

export const ASK_SETTINGS_HREF = '/settings/search-and-assistant?tab=ai-provider';

export function askRefusalOf(error: unknown): { text: string; settingsHref: typeof ASK_SETTINGS_HREF } | null {
  if (!(error instanceof Error)) return null;
  const code = /(?:^|: )([a-z][a-z-]+)$/.exec(error.message)?.[1];
  const backend = code === undefined ? null : missingKeyOf(code);
  return backend === null ? null : { text: ASK_KEY_MISSING_TEXT[backend], settingsHref: ASK_SETTINGS_HREF };
}

/** The refusal's copy, or the error's own message. */
export function askErrorText(error: unknown): string {
  return askRefusalOf(error)?.text ?? (error instanceof Error ? error.message : String(error));
}

/** Whether a shown error is the missing-key refusal (today's copy or one an earlier version saved), which gets a Settings link. */
export function isAskRefusalText(text: string | null): boolean {
  return (
    text !== null &&
    [
      ...Object.values(ASK_KEY_MISSING_TEXT),
      ...Object.values(ASK_KEY_MISSING_LEGACY_TEXT),
      ...ASK_KEY_MISSING_FORMER_TEXTS,
    ].includes(text)
  );
}
