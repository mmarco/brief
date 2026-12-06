/**
 * People › Attention rules (restructure-people-three-tabs): the People and groups | Message types toggle, the board
 * of the chosen view, the notice that reports a saved change with Undo, and the preview rail. The rail reads after
 * the board and never blocks it.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { AttentionBucket } from '../../../../shared/web/attention';
import type { PeopleReviewCounts } from '../../../../shared/web/peopleReview';
import { peopleHref, type PeopleFocus } from '../../pages/peopleLocation.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';
import { Segmented } from '../ui/segmented.js';
import { AttentionBoard } from './PeopleBoard.js';
import { changeNotice, type BoardChange } from './attentionBoard.js';
import { AttentionPreviewRail } from './AttentionPreviewRail.js';

interface Notice {
  text: string;
  /** A saved change: its text gains the moved messages when the preview answers. */
  change?: BoardChange | undefined;
  undo?: (() => Promise<string | null>) | undefined;
  back?: boolean | undefined;
}

export function AttentionRulesTab({
  rules,
  focus,
  review,
  onRules,
  onFocus,
  messageTypes,
}: {
  rules: 'people' | 'messages';
  focus: PeopleFocus | null;
  review: PeopleReviewCounts | null;
  onRules(next: 'people' | 'messages'): void;
  onFocus(next: PeopleFocus | null): void;
  /** The Message types view; it reports its saved changes through the same notice. */
  messageTypes(props: {
    toolbarStart: ReactNode;
    notice: ReactNode;
    onSaved(text: string, undo: () => Promise<string | null>): void;
  }): ReactNode;
}): JSX.Element {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [previewMarks, setPreviewMarks] = useState(true);
  // Manage attention brought the user here in this visit, so the notice keeps the way back.
  const fromList = useRef(false);
  if (focus) fromList.current = true;
  const toggle = (
    <Segmented<'people' | 'messages'>
      label="Priority rules views"
      value={rules}
      testId="attention-rules-toggle"
      onChange={(next) => {
        if (next !== rules) {
          setNotice(null);
          onRules(next);
        }
      }}
      options={[
        { value: 'people', label: 'People and groups' },
        { value: 'messages', label: 'Message types' },
      ]}
    />
  );
  const undone = (refusal: string | null): void => {
    setNotice({ text: refusal ?? 'Undone.', back: fromList.current });
    setPreviewMarks(false);
    setPreviewVersion((n) => n + 1);
  };
  const onMoved = useCallback((moved: { count: number; to: AttentionBucket | null; minimum: boolean }) => {
    setNotice((current) => (current?.change ? { ...current, text: changeNotice(current.change, moved) } : current));
  }, []);
  const noticeLine = notice ? (
    <p role="status" className="brief-rules__notice" data-testid="attention-notice">
      <Icon name="arrow_downward" size={16} />
      <span className="brief-rules__notice-text">{notice.text}</span>
      {notice.undo ? (
        <Button
          variant="ghost"
          size="compact"
          onClick={() => {
            const undo = notice.undo!;
            void undo().then(undone, () => undone('The change could not be undone.'));
          }}
        >
          Undo
        </Button>
      ) : null}
      {notice.back ? (
        <Button asChild variant="ghost" size="compact">
          <Link to={peopleHref({ tab: 'all' })}>Back to All contacts</Link>
        </Button>
      ) : null}
    </p>
  ) : null;
  return (
    <div className="brief-rules" data-testid="attention-rules">
      <div className="brief-rules__main">
        {rules === 'people' ? (
          <AttentionBoard
            toolbarStart={toggle}
            notice={noticeLine}
            focus={focus}
            review={review}
            onFocus={onFocus}
            onMessage={(message) => setNotice(message ? { text: message.text, back: message.back } : null)}
            onSaved={(change, undo) => {
              setNotice({ text: changeNotice(change, null), change, undo, back: fromList.current });
              setPreviewMarks(true);
              setPreviewVersion((n) => n + 1);
            }}
          />
        ) : (
          messageTypes({
            toolbarStart: toggle,
            notice: noticeLine,
            onSaved: (text, undo) => {
              setNotice({ text, undo });
              setPreviewMarks(true);
              setPreviewVersion((n) => n + 1);
            },
          })
        )}
      </div>
      <AttentionPreviewRail version={previewVersion} marks={previewMarks} onMoved={onMoved} />
    </div>
  );
}
