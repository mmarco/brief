import { createContext, useContext, useState, type ReactNode } from 'react';
import { DrilldownLink } from '../NavigationLink.js';
import { Icon } from '../ui/Icon.js';
import { useCitationPreview } from './CitationPreview.js';

/**
 * The user's Tool activity choices by answer id, for one Ask view (refine-contact-ask-presentation D3). The Ask page
 * and a Contact's Ask pane remount every answer when the chat's head moves (a follow-up, Regenerate, a branch switch),
 * so the choice lives here, above that remount. Without a provider an answer keeps its choice only while mounted.
 */
const ToolActivityChoices = createContext<Map<string, boolean> | null>(null);

export function ToolActivityChoicesProvider({ children }: { children: ReactNode }): JSX.Element {
  const [choices] = useState(() => new Map<string, boolean>());
  return <ToolActivityChoices.Provider value={choices}>{children}</ToolActivityChoices.Provider>;
}

/** This answer's Tool activity choice: null until the user opens or closes it. */
export function useToolActivityChoice(answerId: string): [boolean | null, (open: boolean) => void] {
  return usePresentationChoice(answerId);
}

/** This answer's Sources choice is separate from its Tool activity choice. */
export function useSourcesChoice(answerId: string): [boolean | null, (open: boolean) => void] {
  return usePresentationChoice(`sources:${answerId}`);
}

function usePresentationChoice(key: string): [boolean | null, (open: boolean) => void] {
  const choices = useContext(ToolActivityChoices);
  const [choice, setChoice] = useState<boolean | null>(() => choices?.get(key) ?? null);
  return [
    choice,
    (open) => {
      choices?.set(key, open);
      setChoice(open);
    },
  ];
}

/** Shared editorial frame for an explicitly requested Ask answer. */
export function BriefBlock({ children, id, status }: { children: ReactNode; id: string; status: string }): JSX.Element {
  return (
    <article
      className="ask-answer brief-block"
      aria-label="Brief answer"
      data-testid={`ask-answer-${id}`}
      data-status={status}
    >
      {children}
    </article>
  );
}

export function CitePill({
  number,
  title,
  href,
  citationId,
}: {
  number: number;
  title: string;
  href: string | null;
  citationId?: string;
}): JSX.Element {
  const preview = useCitationPreview(citationId, href);
  return href === null ? (
    <span className="citation-chip citation-chip--number" title={title}>
      <Icon name="link" size={12} />
      <span className="citation-chip__number">{number}</span>
    </span>
  ) : (
    <DrilldownLink
      to={href}
      className="citation-chip citation-chip--number"
      title={preview ? undefined : title}
      aria-label={`Source ${number}: ${title}`}
      {...preview}
    >
      <Icon name="link" size={12} />
      <span className="citation-chip__number">{number}</span>
    </DrilldownLink>
  );
}

export function ChatTurn({
  role,
  children,
  messageId,
}: {
  role: 'user' | 'answer';
  children: ReactNode;
  messageId?: string;
}): JSX.Element {
  return (
    <li className={`ask-turn ask-turn--${role}`} data-ask-message-id={messageId}>
      {children}
    </li>
  );
}
