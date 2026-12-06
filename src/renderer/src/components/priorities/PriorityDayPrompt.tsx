/**
 * The new-day band of the Priorities page (add-inbox-priorities task 5.4, spec "A new day asks to keep or reset"; the
 * Subframe mock Priorities, page 1b): one sentence that names the group, then Keep and Reset. The page shows it only
 * while main says there is something to ask (`dayPrompt`), and main decides what each answer does. One click sends one answer. While the answer
 * is in flight, and after it saved, both buttons are off (aria-disabled, so a focused button keeps the focus): the page takes the band away when the re-read says there is
 * nothing more to ask. A read newer than the saved answer that still asks offers both buttons again. An answer that does not save says "Could not save. Try again." and offers both buttons again.
 * The band sends nothing by itself: leaving the page with no choice keeps the marks and counts.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { noticeText } from './PriorityLine';
import type { PrioritiesData } from './usePriorities';
import type { PrioritiesView } from '../../../../shared/web/types/priorities';

/** The band's one sentence (mock page 1b, with "Earlier" for "Yesterday's": the marks can be older). */
export const DAY_PROMPT_TEXT = 'Earlier Today ticks and done counts are still set.';

type Choice = Parameters<PrioritiesData['answerDayPrompt']>[0];

export interface PriorityDayPromptProps {
  onAnswer: PrioritiesData['answerDayPrompt'];
  /** The last read of main that still asks. A newer one after a saved answer offers both buttons again. */
  view: PrioritiesView;
}

export function PriorityDayPrompt({ onAnswer, view }: PriorityDayPromptProps): JSX.Element {
  const textId = useId();
  const [state, setState] = useState<'open' | 'waiting' | 'answered' | 'failed'>('open');
  /** Set at the click, before React renders the buttons off, so a second click in the same moment sends nothing. */
  const busy = useRef(false);
  const latestView = useRef(view);
  latestView.current = view;
  /** The view shown when the answer saved; null while no saved answer waits for its read. */
  const answeredIn = useRef<PrioritiesView | null>(null);

  // A read newer than the saved answer still asks (the page shows the band only then): the band is open again.
  useEffect(() => {
    if (answeredIn.current === null || answeredIn.current === view) return;
    answeredIn.current = null;
    busy.current = false;
    setState('open');
  }, [view]);

  const answer = async (choice: Choice): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setState('waiting');
    const result = await onAnswer(choice);
    if (result?.ok) {
      answeredIn.current = latestView.current;
      setState('answered');
      return;
    }
    busy.current = false;
    setState('failed');
  };

  // Off is aria-disabled, not `disabled`: a focused button keeps the focus while the answer waits; `busy` sends nothing.
  const off = state === 'waiting' || state === 'answered' || undefined;
  return (
    <div className="brief-priorities__day-prompt" role="group" aria-labelledby={textId}>
      <div className="brief-priorities__day-prompt-body">
        <p id={textId} className="brief-priorities__day-prompt-text">
          {DAY_PROMPT_TEXT}
        </p>
        {state === 'failed' && (
          <span role="alert" className="brief-ui-field__error">
            {noticeText({ kind: 'failed' })}
          </span>
        )}
      </div>
      <Button size="compact" variant="secondary" aria-disabled={off} onClick={() => void answer('keep')}>
        Keep
      </Button>
      <Button size="compact" aria-disabled={off} onClick={() => void answer('reset')}>
        Reset
      </Button>
    </div>
  );
}
