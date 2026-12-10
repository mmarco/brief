/** True only when the source account key matches a retired local Apple reader's owned key. */
export function isConfirmedLegacySourceAccount(source: string, accountKey: string): boolean {
  if (source === 'apple-calendar') return /^calendar-account:.+/.test(accountKey);
  if (source === 'apple-contacts') return accountKey === 'contacts-store:local-unified-v1';
  if (source !== 'apple-mail' && source !== 'apple-notes') return false;
  let pair: unknown;
  try {
    pair = JSON.parse(accountKey);
  } catch {
    return false;
  }
  // The local Mail and Notes owners generated a UUID store epoch and serialized it with a native account key.
  // The browser owners use a plain iCloud address; the iCloud Mail store epoch is the literal "icloud".
  return (
    Array.isArray(pair) &&
    pair.length === 2 &&
    typeof pair[0] === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pair[0]) &&
    typeof pair[1] === 'string' &&
    pair[1].length > 0
  );
}
