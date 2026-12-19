/**
 * The matcher's state as one quiet line under the Priorities title (add-inbox-priorities task 5.5, spec "Matching
 * stays inside the provider's limits and reports its state"). `idle`, and a status that is not read yet or whose read
 * failed, draw no visible line, and neither does `no-key`. The states the user repairs in Settings (`off`, `key-refused`,
 * `unavailable`) link to the Inbox priority matching section of Settings › AI provider. `paused` names no cause: main reports it for a provider it cannot reach and for a local failure.
 * `unavailable` on Ollama says that matching waits until Ollama is running. Only OpenRouter has a Shortlist model, so
 * only an OpenRouter run reports `ranking` or `ranking-limit`; main clears them when the vendor changes.
 *
 * Assistive technology: a visually hidden polite live region (`role="status"`) stays mounted as long as this component,
 * empty while idle, so the first state after idle is announced too (a region inserted with its text often is not). It
 * holds one sentence per state, so a state change is announced once. While matching, the visible counts change many
 * times; they stay outside the live region, which says only that matching is in progress. In the other states the live
 * region holds the visible sentence, so the visible copy is hidden from assistive technology and is read once.
 */
import { Link } from 'react-router-dom';
import type { PriorityMatchingStatus } from '../../../../shared/web/types/priorities';
import { priorityKeyRefusedText, priorityUnavailableText } from './priorityMatchingText';

const SETTINGS_HREF = '/settings/search-and-assistant?tab=ai-provider&section=matching';

interface Line {
  /** What the live region says; it changes only when the state changes. */
  announced: string;
  /** What the line shows. */
  shown: string;
  /** True when the user repairs the state in Settings › AI provider. */
  settings: boolean;
}

function lineFor(status: PriorityMatchingStatus): Line | null {
  const said = (shown: string, settings = false): Line => ({ announced: shown, shown, settings });
  switch (status.state) {
    case 'idle':
    // No saved key: the page shows its description, not a request for a key. Settings › AI provider has the key field.
    case 'no-key':
      return null;
    case 'ranking-limit':
      return said('The Shortlist model cannot rank this many messages in one run.', true);
    case 'ranking':
      return said(`Ranking messages for priorities · ${status.done} of ${status.total}`);
    case 'matching':
      return {
        announced: 'Matching messages to your priorities.',
        shown: `Matching ${status.done.toLocaleString()} of ${status.total.toLocaleString()} ${status.total === 1 ? 'message' : 'messages'}`,
        settings: false,
      };
    case 'off':
      return said('Priority matching is off.', true);
    case 'key-refused':
      return said(priorityKeyRefusedText(status.provider), true);
    case 'unavailable':
      return said(priorityUnavailableText(status.provider), true);
    case 'paused':
      return said('Matching is paused. It continues on its own.');
    default: {
      const unhandled: never = status;
      return unhandled;
    }
  }
}

/** True when the matcher has a state to show; false while the page shows its description in that place. */
export function showsMatchingStatus(status: PriorityMatchingStatus | null): boolean {
  return status !== null && lineFor(status) !== null;
}

export function PriorityMatchingStatusLine({ status }: { status: PriorityMatchingStatus | null }) {
  const line = status && lineFor(status);
  return (
    <>
      <span role="status" className="brief-visually-hidden">
        {line?.announced}
      </span>
      {line && (
        <p className="brief-priorities__status">
          <span
            className="brief-priorities__status-text"
            aria-hidden={line.announced === line.shown ? true : undefined}
          >
            {line.shown}
          </span>
          {line.settings && (
            <>
              {' '}
              <Link to={SETTINGS_HREF}>Settings › AI provider</Link>
            </>
          )}
        </p>
      )}
    </>
  );
}
