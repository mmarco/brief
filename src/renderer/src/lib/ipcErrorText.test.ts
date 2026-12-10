import { describe, expect, it } from 'vitest';
import { GENERAL_ACTION_FAILURE, ipcErrorText } from './ipcErrorText.js';

const wrap = (channel: string, body: string): Error => new Error(`Error invoking remote method '${channel}': ${body}`);

// Value: protects=source-item-resilience "A row reports each failure by its kind": a refused Settings action shows a
// plain sentence; fails_when=the banner shows the IPC channel, an error class name or an error code; seen=the Slack
// Electron spec showed "Error invoking remote method 'brief:deleteSourceData': SourceContractError: disconnect-pending".
describe('ipcErrorText', () => {
  it('gives the unfinished disconnection its own sentence', () => {
    expect(
      ipcErrorText(
        wrap(
          'brief:deleteSourceData',
          'SourceContractError: disconnect-pending: Retry the unfinished disconnection in Settings first',
        ),
      ),
    ).toBe('Brief has not finished a disconnection of this account. Select Retry on it first.');
  });

  it('gives each retention refusal its own sentence', () => {
    const texts = [
      'deletion-not-pending',
      'records-remain',
      'invalid-retention-scope',
      'invalid-retention-request',
      'invalid-retention-source',
      'unsupported-account-target',
      'unknown-account',
      'account-required',
      'apple-removal-pending',
      'slack-cleanup-pending',
      'outlook-mail-retention-pending',
    ].map((code) => ipcErrorText(wrap('brief:disconnectConnector', `SourceContractError: ${code}`)));
    for (const text of texts) expect(text).not.toBe(GENERAL_ACTION_FAILURE);
    expect(ipcErrorText(wrap('x', 'Error: slack-cleanup-pending'))).toBe(
      'Brief is still removing the data of an earlier disconnection of this account. Wait until it finishes, then try again.',
    );
  });

  it('reads a code of the shared failure table in its plain words', () => {
    expect(ipcErrorText(wrap('brief:connectConnector', 'SourceContractError: disabled-account'))).toBe(
      'The account is turned off in Brief.',
    );
    expect(ipcErrorText(wrap('brief:checkBrowserAccount', 'Error: slack-offline'))).toBe('Slack did not answer.');
  });

  it('gives the general sentence for an unknown error', () => {
    expect(ipcErrorText(wrap('brief:deleteSourceData', 'SqliteError: busy'))).toBe(GENERAL_ACTION_FAILURE);
    expect(ipcErrorText(wrap('brief:deleteSourceData', 'Error: DB not open'))).toBe(GENERAL_ACTION_FAILURE);
    expect(ipcErrorText(wrap('brief:connectConnector', 'Error: Unknown connector id: gmail'))).toBe(
      GENERAL_ACTION_FAILURE,
    );
    expect(ipcErrorText(wrap('brief:connectConnector', 'Error: some-new-code'))).toBe(GENERAL_ACTION_FAILURE);
    expect(ipcErrorText(new Error('worker gone'))).toBe(GENERAL_ACTION_FAILURE);
    expect(ipcErrorText(undefined)).toBe(GENERAL_ACTION_FAILURE);
    expect(GENERAL_ACTION_FAILURE).toBe('Brief could not do that. Try again.');
  });

  it('keeps a sentence that main wrote for the user', () => {
    const sentence = 'Choose whether to keep or delete imported data before disconnecting.';
    expect(ipcErrorText(wrap('brief:disconnectConnector', `Error: ${sentence}`))).toBe(sentence);
    expect(ipcErrorText(new Error(sentence))).toBe(sentence);
    // The sentence after an unknown code shows, and ends as a sentence.
    expect(ipcErrorText(wrap('brief:x', 'Error: some-new-code: Close the other window first'))).toBe(
      'Close the other window first.',
    );
  });

  it('never shows the channel, a class name or a code', () => {
    const raw = [
      "Error invoking remote method 'brief:deleteSourceData': SourceContractError: disconnect-pending: Retry the unfinished disconnection in Settings first",
      "Error invoking remote method 'brief:disconnectConnector': SourceContractError: deletion-not-pending",
      "Error invoking remote method 'brief:connectConnector': Error: apple-removal-pending",
      "Error invoking remote method 'brief:connectConnector': SourceContractError: whatsapp-cleanup-pending",
      "Error invoking remote method 'brief:connectConnector': Error: account-required",
      "Error invoking remote method 'brief:connectConnector': SourceContractError: disabled-account",
      "Error invoking remote method 'brief:checkBrowserAccount': Error: icloud-unavailable",
      "Error invoking remote method 'brief:cancelConnect': Error: cancelConnect: slack is not cancellable",
      "Error invoking remote method 'brief:deleteSourceData': SqliteError: SQLITE_BUSY: database is locked",
      "Error invoking remote method 'brief:connectConnector': TypeError: Cannot read properties of undefined (reading 'id')",
      "Error invoking remote method 'brief:connectConnector': Error: Unknown connector id: google-drive",
      "Error invoking remote method 'brief:x': Error: some-new-code: Use the outlook-mail page first.",
      'Error invoking remote method: email-compose-draft-parent',
      'Error: Error: stale-delete-preview',
      'ipc-failed',
      'timeout',
      '',
    ];
    for (const message of raw)
      expect(ipcErrorText(new Error(message))).not.toMatch(
        /Error invoking remote method|[A-Z][a-zA-Z]+Error:|\b[a-z]+(-[a-z0-9]+)+\b/,
      );
  });
});
