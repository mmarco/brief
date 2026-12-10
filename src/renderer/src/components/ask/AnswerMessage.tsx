/**
 * One answer, as it streams and after (D52, D54, D63, §4.3 "Answer states";
 * tool blocks and numbered chips since mcp-tool-ask).
 *
 * On the Ask page, Tool activity follows the answer and read line. In a Contact
 * pane, it precedes the answer, and Sources is a separate disclosure.
 *
 * The shared Markdown viewer parses accumulated text once, protecting citations
 * before parsing and authorizing chips in its AST. Sources uses that same order.
 *
 * A chip is only drawn for a record the model actually received; anything
 * else renders as plain text and the message says some citations were
 * removed. The label under every answer names the model and tier that
 * produced it, and why the router used a different one (D48).
 *
 * Never dangerouslySetInnerHTML: answer text is model output over connector
 * content, and the chip label is user data React escapes.
 */

import { DrilldownLink } from '../NavigationLink.js';
import { MarkdownViewer, useMarkdownDocument } from '../markdown/MarkdownViewer.js';
import type { AnswerContact } from '../markdown/contactTags.js';
import { citationHref } from '../markdown/citations.js';
import type { ChatMessage, ChatToolCall, ContextItem, LlmDowngradeReason } from '../../../../shared/web/types.js';
import { CitationPreviewScope } from './CitationPreview.js';
import { ToolCallBlock, toolLabel } from './ToolCallBlock.js';
import { BriefBlock, useSourcesChoice, useToolActivityChoice } from './AnswerPresentation.js';
import { askReadSummary } from '../../lib/askReadSummary.js';
import { useId, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { Button, IconButton, InlineAction } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';

export const ANSWER_COPY = {
  stopped: 'Stopped',
  interrupted: 'Interrupted',
  cutOff: 'Answer cut off at the length limit',
  citationsRemoved: 'Some citations were removed',
  noSources: 'No sources from your data',
  retry: 'Retry',
  regenerate: 'Regenerate',
  stop: 'Stop',
  copy: 'Copy',
  toolLimit: 'Used every tool call this answer was allowed; it answered with what it found.',
  sources: 'Sources',
  toolActivity: 'Tool activity',
  previousBranch: 'Previous answer',
  nextBranch: 'Next answer',
} as const;

const DOWNGRADE_COPY: Record<LlmDowngradeReason, string> = {
  // The chosen cloud backend (Claude or LLM API) had no key; the message keeps
  // only the route that ran, so the label names neither (add-llmapi-ask-backend).
  'no-key': 'no API key',
  'personal-local': 'personal content stays on this Mac',
};

/** "claude-sonnet-5 · Tier 1" or "Ternary-Bonsai-2-27B · Tier 0 · no API key". */
export function routeLabel(message: ChatMessage): string | null {
  if (message.modelId === null || message.tier === null) return null;
  const base = `${message.modelId} · Tier ${message.tier}`;
  return message.downgradeReason === null ? base : `${base} · ${DOWNGRADE_COPY[message.downgradeReason]}`;
}

interface Props {
  message: ChatMessage;
  contacts?: readonly AnswerContact[];
  /** The tool calls this answer made, in order. */
  toolCalls?: readonly ChatToolCall[];
  /** Records' titles and saved-copy links by content id, for the tool blocks. */
  recordTitle?: (contentId: string) => string | undefined;
  recordHref?: (contentId: string) => string | undefined;
  /** The saved copies this answer's tool calls read, for the per-source read line. */
  readItems?: readonly ContextItem[];
  /** Switch to the previous or next answer to the same question. */
  onBranch?: ((delta: -1 | 1) => void) | undefined;
  /** Cited id → the source's title, for the chip's label. */
  titleById: ReadonlyMap<string, string>;
  hrefById?: ReadonlyMap<string, string>;
  copiesById?: ReadonlyMap<string, ContextItem> | undefined;
  /** `pane` in a Contact's Ask pane (align-contact-page-with-mocks D7): "Brief", no model line, compact actions. */
  variant?: 'page' | 'pane' | 'dock' | undefined;
  /** The answer used no sources, so it says so (§4.3). */
  noSources: boolean;
  /**
   * A regenerate is already in flight for this chat. The button disables the
   * moment it is clicked rather than when the row turns `streaming`, because
   * main only learns about the new answer after the refetch and two clicks
   * inside that window started two billed streams.
   */
  regenerating?: boolean;
  onStop: () => void;
  onRegenerate: () => void;
  onCopy: () => void;
}

/** An answer action: a Secondary Button in a conversation, a small strong text action in a Contact's Ask pane. */
function AnswerAction({ pane, ...props }: { pane: boolean } & ComponentProps<'button'>): JSX.Element {
  return pane ? <InlineAction size="small" strong {...props} /> : <Button variant="secondary" {...props} />;
}

export function AnswerMessage({
  message,
  contacts,
  toolCalls = [],
  recordTitle = () => undefined,
  recordHref = () => undefined,
  readItems = [],
  onBranch,
  titleById,
  hrefById,
  copiesById,
  noSources,
  regenerating = false,
  onStop,
  onRegenerate,
  onCopy,
  variant = 'page',
}: Props): JSX.Element {
  const streaming = message.status === 'streaming';
  const label = routeLabel(message);
  const document = useMarkdownDocument(message.content, { streaming, titleById, hrefById }, undefined, contacts);
  const cited = document.cited;
  const read = askReadSummary(readItems);
  // Tool activity follows the stream until the user chooses; then the choice holds for this answer, also across the
  // remount a moving chat head causes (D3, useToolActivityChoice).
  const [toolsChoice, setToolsChoice] = useToolActivityChoice(message.id);
  const toolsExpanded = toolsChoice ?? streaming;
  const dock = variant === 'dock';
  const pane = dock || variant === 'pane';
  const [sourcesChoice, setSourcesChoice] = useSourcesChoice(message.id);
  const sourcesExpanded = sourcesChoice ?? false;
  const linkedCitations = cited.filter((id) => citationHref(id, hrefById) !== null);
  const shownCitations = linkedCitations;
  const runningCall = toolCalls.find((call) => call.status === 'running');
  const activityStatus = toolCalls.some((call) => call.status === 'error')
    ? 'Failed'
    : runningCall
      ? `Running · ${toolLabel(runningCall)}`
      : toolCalls.some((call) => call.status === 'cancelled')
        ? 'Stopped'
        : 'Complete';
  const toolsId = useId();
  const toolsToggleId = `${toolsId}-toggle`;
  const toolsRegionId = `${toolsId}-calls`;
  const sourcesId = useId();
  const sourcesRegionId = `${sourcesId}-links`;
  // The pane shows Tool activity before the text while streaming and after it once finished. That move mounts a new
  // toggle, so a toggle that had focus before the move gets it back.
  const toolsToggle = useRef<HTMLButtonElement>(null);
  const toolsAbove = pane && streaming;
  const placedAbove = useRef(toolsAbove);
  const toggleFocusedBeforeMove = useRef(false);
  if (placedAbove.current !== toolsAbove)
    toggleFocusedBeforeMove.current =
      toolsToggle.current !== null && toolsToggle.current === globalThis.document?.activeElement;
  useLayoutEffect(() => {
    if (placedAbove.current === toolsAbove) return;
    placedAbove.current = toolsAbove;
    if (toggleFocusedBeforeMove.current && toolsToggle.current?.isConnected)
      toolsToggle.current.focus({ preventScroll: true });
    toggleFocusedBeforeMove.current = false;
  }, [toolsAbove]);
  const toolActivity = toolCalls.length > 0 && (
    <div className="ask-answer__tools" data-testid="ask-tools">
      <button
        ref={toolsToggle}
        type="button"
        id={toolsToggleId}
        className="ask-answer__tools-toggle"
        aria-label={ANSWER_COPY.toolActivity}
        aria-description={pane ? activityStatus : undefined}
        aria-expanded={pane ? (toolsChoice ?? false) : toolsExpanded}
        aria-controls={toolsRegionId}
        onClick={() => setToolsChoice(!(pane ? (toolsChoice ?? false) : toolsExpanded))}
      >
        <Icon name="chevron_right" size={16} className="ask-answer__tools-chevron" />
        <span className="ask-answer__tools-label">{ANSWER_COPY.toolActivity}</span>
        {pane && (
          <span className="ask-answer__tools-status" aria-live="polite">
            {' '}
            · {activityStatus}
          </span>
        )}
      </button>
      <div
        id={toolsRegionId}
        className="ask-answer__tools-calls"
        hidden={!(pane ? (toolsChoice ?? false) : toolsExpanded)}
        onFocus={() => {
          if (toolsChoice === null) setToolsChoice(true);
        }}
      >
        {toolCalls.map((call) => (
          <ToolCallBlock
            key={call.id}
            call={call}
            titleFor={recordTitle}
            hrefFor={recordHref}
            sentTo={message.modelId}
          />
        ))}
      </div>
    </div>
  );
  const sourcesList = shownCitations.length > 0 && (
    <ol
      id={pane ? sourcesRegionId : undefined}
      className="ask-answer__sources"
      aria-label={ANSWER_COPY.sources}
      data-testid="ask-answer-sources"
      hidden={pane && !dock && !sourcesExpanded}
      onFocus={() => {
        if (pane && sourcesChoice === null) setSourcesChoice(true);
      }}
    >
      {shownCitations.map((id) => {
        const href = citationHref(id, hrefById);
        const title = titleById.get(id)!;
        return <li key={id}>{href === null ? title : <DrilldownLink to={href}>{title}</DrilldownLink>}</li>;
      })}
    </ol>
  );

  return (
    <BriefBlock id={message.id} status={message.status}>
      {pane && streaming && toolActivity}
      <div className="ask-answer__text">
        <CitationPreviewScope answerId={message.id} copies={copiesById}>
          <MarkdownViewer document={document} />
        </CitationPreviewScope>
      </div>
      {read !== null && (
        <p className="ask-answer__note ask-answer__read" data-testid="ask-answer-read">
          {read}
        </p>
      )}
      {(!pane || !streaming) && toolActivity}
      {pane && !dock && shownCitations.length > 0 && (
        <div className="ask-answer__sources-disclosure">
          <button
            type="button"
            className="ask-answer__tools-toggle"
            data-testid="ask-sources-toggle"
            aria-label={`${ANSWER_COPY.sources}, ${shownCitations.length}`}
            aria-expanded={sourcesExpanded}
            aria-controls={sourcesRegionId}
            onClick={() => setSourcesChoice(!sourcesExpanded)}
          >
            <Icon name="chevron_right" size={16} className="ask-answer__tools-chevron" />
            {ANSWER_COPY.sources} · {shownCitations.length}
          </button>
          {sourcesList}
        </div>
      )}
      {message.notice === 'tool-limit' && (
        <p className="ask-answer__note" data-testid="ask-answer-tool-limit">
          {ANSWER_COPY.toolLimit}
        </p>
      )}

      {noSources && (
        <p className="ask-answer__note" data-testid="ask-answer-no-sources">
          {ANSWER_COPY.noSources}
        </p>
      )}
      {message.finish === 'length' && (
        <p className="ask-answer__note" data-testid="ask-answer-cut-off">
          {ANSWER_COPY.cutOff}
        </p>
      )}
      {message.citationsRemoved && (
        <p className="ask-answer__note" data-testid="ask-answer-citations-removed">
          {ANSWER_COPY.citationsRemoved}
        </p>
      )}
      {message.status === 'cancelled' && <p className="ask-answer__note">{ANSWER_COPY.stopped}</p>}
      {message.status === 'interrupted' && <p className="ask-answer__note">{ANSWER_COPY.interrupted}</p>}
      {message.status === 'error' && message.error !== null && (
        <p role="alert" className="ask-answer__error" data-testid="ask-answer-error">
          {message.error}
        </p>
      )}

      <div className={pane ? 'ask-answer__actions ask-answer__actions--compact' : 'ask-answer__actions'}>
        {message.siblingCount > 1 && onBranch && (
          <span className="ask-branches" data-testid="ask-branches">
            {/* Branch arrows are icon actions in both layouts, so the pane keeps a 32px target. */}
            <IconButton
              variant={variant === 'pane' ? 'ghost' : 'secondary'}
              size={variant === 'pane' ? 'compact' : 'default'}
              className="ask-answer__action"
              label={ANSWER_COPY.previousBranch}
              disabled={streaming || message.siblingIndex === 0}
              onClick={() => onBranch(-1)}
            >
              ‹
            </IconButton>
            <span>
              {message.siblingIndex + 1}/{message.siblingCount}
            </span>
            <IconButton
              variant={variant === 'pane' ? 'ghost' : 'secondary'}
              size={variant === 'pane' ? 'compact' : 'default'}
              className="ask-answer__action"
              label={ANSWER_COPY.nextBranch}
              disabled={streaming || message.siblingIndex === message.siblingCount - 1}
              onClick={() => onBranch(1)}
            >
              ›
            </IconButton>
          </span>
        )}
        {streaming ? (
          <AnswerAction pane={pane} className="ask-answer__action" onClick={onStop} data-testid="ask-stop">
            {ANSWER_COPY.stop}
          </AnswerAction>
        ) : (
          <>
            <AnswerAction pane={pane} className="ask-answer__action" onClick={onCopy} data-testid="ask-copy">
              {ANSWER_COPY.copy}
            </AnswerAction>
            <AnswerAction
              pane={pane}
              className="ask-answer__action"
              onClick={onRegenerate}
              disabled={regenerating}
              data-testid="ask-regenerate"
            >
              {message.status === 'error' ? ANSWER_COPY.retry : ANSWER_COPY.regenerate}
            </AnswerAction>
          </>
        )}
        {label !== null && !pane && (
          <span className="ask-answer__route" data-testid="ask-answer-route">
            {label}
          </span>
        )}
      </div>
    </BriefBlock>
  );
}
