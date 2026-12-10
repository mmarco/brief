/**
 * The text of a refused IPC call, for a page (source-item-resilience "A row reports each failure by its kind"). Electron
 * wraps a handler's error as "Error invoking remote method '<channel>': <Name>: <message>". This function removes the
 * wrapper and the class name. It never returns the channel, a class name or a code.
 *
 * The rest of the message is a code, a code and a sentence ("disconnect-pending: Retry …"), or a sentence. A code is
 * lower-case words joined by hyphens. The order of the texts:
 * 1. A retention refusal of main has its own sentence here.
 * 2. A code of the shared failure table gives its plain words (`failureWhat`).
 * 3. A plain sentence that main wrote for the user shows as it is.
 * 4. Anything else gives the general sentence.
 */
import { failureWhat } from '../../../shared/web/sourceFailureCopy.js';
import { isFailureCode } from '../../../shared/web/sourceFailureCodes.js';

/** The text of a refused action that has no text of its own. */
export const GENERAL_ACTION_FAILURE = 'Brief could not do that. Try again.';

const STILL_REMOVING =
  'Brief is still removing the data of an earlier disconnection of this account. Wait until it finishes, then try again.';
const LOOK_AGAIN = 'Brief cannot do that for this account now. Look at the account again, then try again.';

/** The refusals that a Disconnect, a Delete or a Connect gets while a retention operation is open or gone. */
const RETENTION_TEXT: Readonly<Record<string, string>> = {
  // requireNoRetentionConflict (src/db/source/sourceRetentionOperations.ts).
  'disconnect-pending': 'Brief has not finished a disconnection of this account. Select Retry on it first.',
  // The neighbours in src/db/source/sourceRetention.ts and src/main/sourceControl.ts.
  'deletion-not-pending': 'Brief is no longer deleting this account. Look at the account again before you try again.',
  'records-remain': 'Brief has not removed all the data of this account yet. Select Retry on it to continue.',
  'invalid-retention-scope': 'Brief holds no data for that account. Look at the accounts again, then try again.',
  'invalid-retention-request': LOOK_AGAIN,
  'invalid-retention-source': LOOK_AGAIN,
  'unsupported-account-target': LOOK_AGAIN,
  'unknown-account': 'Brief no longer holds that account. Look at the accounts again.',
  'account-required': 'Choose an account first, then try again.',
  'apple-removal-pending':
    'Brief is still removing the data of your Apple Account. Wait until it finishes, then try again.',
};

/** The code of each source whose earlier Disconnect is not finished ("slack-cleanup-pending"). */
const STILL_REMOVING_CODE = /-(cleanup|retention)-pending$/;

const PREFIX = /^Error invoking remote method(?: '[^']*')?: /;
/** A class name before the message: "Error: ", "SourceContractError: ", "AskKeyRejected: ". */
const CLASS_NAME = /^[A-Z][A-Za-z0-9]*: /;
/** A code, alone or before a colon and a sentence. */
const CODE = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?::\s*([\s\S]*))?$/;
/** Text that shows a code, a class name or a technical value. */
const NOT_PLAIN = /[a-z]+(-[a-z0-9]+)+|[A-Z][a-zA-Z]+Error|[A-Z_]{3,}|[:/\\'"`(){}[\]<>=_]/;

/** A sentence for the user: it starts with a capital letter, has 2 words or more and shows nothing technical. */
function plainSentence(text: string, o: { needsEnd: boolean }): string | null {
  const trimmed = text.trim();
  if (!/^[A-Z][a-z]* [^\n]*[a-z0-9.!?]$/.test(trimmed) || NOT_PLAIN.test(trimmed)) return null;
  if (/[.!?]$/.test(trimmed)) return trimmed;
  return o.needsEnd ? null : `${trimmed}.`;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The text of a rejected IPC call, for a page. */
export function ipcErrorText(error: unknown): string {
  let message = (error instanceof Error ? error.message : typeof error === 'string' ? error : '').trim();
  message = message.replace(PREFIX, '');
  while (CLASS_NAME.test(message)) message = message.replace(CLASS_NAME, '');
  const match = CODE.exec(message);
  if (!match) return plainSentence(message, { needsEnd: true }) ?? GENERAL_ACTION_FAILURE;
  const [, code, rest] = match as unknown as [string, string, string | undefined];
  if (Object.hasOwn(RETENTION_TEXT, code)) return RETENTION_TEXT[code]!;
  if (STILL_REMOVING_CODE.test(code)) return STILL_REMOVING;
  // The table's words are the project's own plain text (make-source-imports-resilient D11).
  if (isFailureCode(code)) return `${capital(failureWhat(code))}.`;
  return (rest === undefined ? null : plainSentence(rest, { needsEnd: false })) ?? GENERAL_ACTION_FAILURE;
}
