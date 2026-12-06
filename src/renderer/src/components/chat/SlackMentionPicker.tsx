import { useEffect, useState, type RefObject } from 'react';
import type { SlackMentionSuggestion } from '../../../../shared/web/slackSend';
import { brief } from '../../lib/brief.js';

/** A local, account-bound person picker. The textarea keeps keyboard focus. */
export function SlackMentionPicker({
  textarea,
  accountId,
  query,
  onChoose,
  onDismiss,
}: {
  textarea: RefObject<HTMLTextAreaElement>;
  accountId: string;
  query: string;
  onChoose: (person: SlackMentionSuggestion) => void;
  onDismiss: () => void;
}): JSX.Element {
  const [people, setPeople] = useState<SlackMentionSuggestion[]>([]);
  const [active, setActive] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let current = true;
    if (query.length > 200) {
      setPeople([]);
      return;
    }
    void brief()
      .slackMentionSuggestions({ accountId, query, limit: 20 })
      .then((result) => {
        if (current) {
          setPeople(result.slice(0, 20));
          setActive(0);
          setUnavailable(false);
        }
      })
      .catch(() => {
        if (current) {
          setPeople([]);
          setUnavailable(true);
        }
      });
    return () => {
      current = false;
    };
  }, [accountId, query]);
  useEffect(() => {
    const input = textarea.current;
    if (!input) return;
    const keydown = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismiss();
        return;
      }
      if (event.key === 'ArrowDown' && people.length) {
        event.preventDefault();
        setActive((index) => (index + 1) % people.length);
        return;
      }
      if (event.key === 'ArrowUp' && people.length) {
        event.preventDefault();
        setActive((index) => (index - 1 + people.length) % people.length);
        return;
      }
      if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && people[active]) {
        event.preventDefault();
        onChoose(people[active]);
      }
    };
    input.addEventListener('keydown', keydown, true);
    return () => input.removeEventListener('keydown', keydown, true);
  }, [textarea, people, active, onChoose, onDismiss]);
  return (
    <div className="chat-mention-picker" role="listbox" aria-label="Slack people">
      {people.length ? (
        people.map((person, index) => (
          <button
            key={person.userId}
            type="button"
            role="option"
            aria-selected={index === active}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onChoose(person);
              textarea.current?.focus();
            }}
          >
            <span>{person.label}</span>
            {person.handle && <small>@{person.handle}</small>}
          </button>
        ))
      ) : (
        <p role="status">{unavailable ? 'Held people are unavailable. Retry typing.' : 'No held people match.'}</p>
      )}
    </div>
  );
}
