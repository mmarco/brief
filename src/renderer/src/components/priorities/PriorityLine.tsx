/**
 * One priority on the Priorities page (add-inbox-priorities, spec "The user writes priorities as free text"). Its text is
 * a field: Enter (the focus stays) or leaving the field saves a changed text once, Escape brings back the saved text,
 * and an empty text brings back the saved text without a write. Remove deletes the priority. A refusal shows beside the
 * line and keeps what the user typed. A failed save shows "Could not save. Try again." beside the line and brings back
 * the last saved text. The field sets no length limit: main refuses a text over 200 characters and the line says so.
 * The answer of an edit applies only when the user has not typed since it was sent. Escape while an edit waits shows
 * the text that the edit's answer establishes: the edited text when it saved, else the last saved text.
 *
 * The Today mark (task 5.4, spec "The user marks priorities for today") is the line's last control, a checkbox named
 * "Today: <text>". It shows the saved mark only; a change that does not save leaves the mark as saved and shows "Could
 * not save. Try again." beside the line. One click sends one request: a click while one waits sends nothing. The mark
 * is not a drag handle.
 *
 * `leading` is a slot for the drag handle of task 5.3; the line draws nothing when it is not given. `lineRef`, `style` and `dragging` let a sortable list place the line while the user moves it.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import type { PrioritiesData } from './usePriorities';
import {
  PRIORITY_LIMIT,
  PRIORITY_TEXT_MAX,
  type Priority,
  type PriorityRejection,
  type PriorityWriteResult,
} from '../../../../shared/web/types/priorities';

/** What a line or the new line shows after a write that did not save. */
export type PriorityNotice = { kind: 'refused'; reason: PriorityRejection } | { kind: 'failed' };

const REFUSALS: Record<PriorityRejection, string> = {
  limit: `The limit is ${PRIORITY_LIMIT} priorities.`,
  empty: 'A priority needs some text.',
  'too-long': `A priority holds at most ${PRIORITY_TEXT_MAX} characters.`,
  'not-found': 'This priority no longer exists.',
};

/**
 * The sentence for a notice. A failed save has one fixed sentence: the hook's error is shared by every field, changes
 * after a later write or read, and can be a long technical string.
 */
export function noticeText(notice: PriorityNotice): string {
  return notice.kind === 'refused' ? REFUSALS[notice.reason] : 'Could not save. Try again.';
}

/** The notice for a write's answer, or null when it saved. */
export function noticeFor(result: PriorityWriteResult<object> | null): PriorityNotice | null {
  if (result === null) return { kind: 'failed' };
  return result.ok ? null : { kind: 'refused', reason: result.reason };
}

export interface PriorityLineProps {
  priority: Priority;
  /** The quadrant's title, for the field's accessible name. */
  quadrantTitle: string;
  onEditText: PrioritiesData['editText'];
  onRemove: PrioritiesData['remove'];
  /** Before the text: the drag handle of task 5.3. */
  leading?: ReactNode | undefined;
  /** Sets or clears the Today mark. Without it the line draws no mark. */
  onSetToday?: PrioritiesData['setToday'] | undefined;
  /** The line's element, for the sortable list that measures and moves it. */
  lineRef?: Ref<HTMLLIElement> | undefined;
  /** The sortable list's transform and transition while lines move. */
  style?: CSSProperties | undefined;
  /** True while the user holds this line. */
  dragging?: boolean | undefined;
}

export function PriorityLine({
  priority,
  quadrantTitle,
  onEditText,
  onRemove,
  leading,
  onSetToday,
  lineRef,
  style,
  dragging = false,
}: PriorityLineProps): JSX.Element {
  const [draft, setDraft] = useState(priority.text);
  const [notice, setNotice] = useState<PriorityNotice | null>(null);
  const [todayFailed, setTodayFailed] = useState(false);
  const editing = useRef(false);
  /** The text of the last edit sent from this field, until the user types again: one action sends one write. */
  const sent = useRef<string | null>(null);
  /** True while an edit from this field waits for its answer. */
  const saving = useRef(false);
  /** True when the user pressed Escape while an edit waited, and has not typed since: the answer sets the field. */
  const escaped = useRef(false);
  /** True while a Today change waits for its answer: one click sends one request. */
  const todayBusy = useRef(false);
  /** The last saved text, for an answer that lands after a re-read changed it. */
  const savedText = useRef(priority.text);
  savedText.current = priority.text;
  const messageId = useId();
  const todayMessageId = useId();
  const marked = priority.todayMarkedAt !== null;

  // A saved text from a re-read replaces the field, unless the user is typing in it. A saved text that differs from
  // the last sent text (another window saved one) makes the next save compare with the new text, so the typed text can
  // be sent again. While an edit waits for its answer, the answer decides.
  useEffect(() => {
    if (!editing.current) setDraft(priority.text);
    if (!saving.current && sent.current !== null && sent.current !== priority.text) sent.current = null;
  }, [priority.text]);

  const save = async (): Promise<void> => {
    const text = draft.trim();
    if (text === '' || text === priority.text) {
      setDraft(priority.text);
      return;
    }
    if (text === sent.current) return;
    sent.current = text;
    saving.current = true;
    escaped.current = false;
    setNotice(null);
    const result = await onEditText(priority.id, text);
    saving.current = false;
    // Escape during the wait asked for the saved text: this answer says what it is. A saved edit is it (and the next
    // leave sends nothing); else the text before the edit is, and a failure says so.
    if (escaped.current) {
      escaped.current = false;
      if (result?.ok) {
        sent.current = result.priority.text;
        setDraft(result.priority.text);
        setNotice(null);
      } else {
        setDraft(savedText.current);
        setNotice(result === null ? { kind: 'failed' } : null);
      }
      return;
    }
    // The user typed after the edit was sent: the field and its notice belong to the newer text.
    if (sent.current !== text) return;
    setNotice(noticeFor(result));
    if (result?.ok) setDraft(result.priority.text);
    // A failed save leaves the last saved state on the page (spec "Save fails"); a refusal keeps the typed text.
    else if (result === null) setDraft(savedText.current);
  };

  // The mark shows the saved state only: the re-read after a saved change sets it, and a change that did not save
  // leaves it as it was and says so.
  const setToday = async (next: boolean): Promise<void> => {
    if (!onSetToday || todayBusy.current) return;
    todayBusy.current = true;
    setTodayFailed(false);
    const result = await onSetToday(priority.id, next);
    todayBusy.current = false;
    setTodayFailed(!result?.ok);
  };

  const removeLine = async (): Promise<void> => {
    setNotice(null);
    setNotice(noticeFor(await onRemove(priority.id)));
  };

  return (
    <li
      ref={lineRef}
      className={`brief-priorities__line${dragging ? ' brief-priorities__line--dragging' : ''}`}
      style={style}
    >
      {leading}
      <div className="brief-priorities__line-body">
        <textarea
          className="brief-priorities__text"
          rows={1}
          value={draft}
          aria-label={`Priority in ${quadrantTitle}`}
          aria-describedby={notice ? messageId : undefined}
          onFocus={() => {
            editing.current = true;
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            setNotice(null);
            sent.current = null;
            escaped.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void save();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(priority.text);
              setNotice(null);
              sent.current = null;
              if (saving.current) escaped.current = true;
            }
          }}
          onBlur={() => {
            editing.current = false;
            void save();
          }}
        />
        {notice && (
          <p id={messageId} role="alert" className="brief-ui-field__error">
            {noticeText(notice)}
          </p>
        )}
        {todayFailed && (
          <p id={todayMessageId} role="alert" className="brief-ui-field__error">
            {noticeText({ kind: 'failed' })}
          </p>
        )}
      </div>
      <IconButton
        size="compact"
        label={`Remove ${priority.text}`}
        className="brief-priorities__remove"
        onClick={() => void removeLine()}
      >
        <Icon name="close" size={18} />
      </IconButton>
      {onSetToday && (
        // The cell is the label, so the whole Today column of the line toggles the mark.
        <label className="brief-priorities__today">
          <input
            type="checkbox"
            checked={marked}
            aria-label={`Today: ${priority.text}`}
            aria-describedby={todayFailed ? todayMessageId : undefined}
            onChange={(event) => void setToday(event.target.checked)}
          />
        </label>
      )}
    </li>
  );
}
