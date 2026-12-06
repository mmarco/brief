/**
 * The attention source tooltip (restructure-people-three-tabs D6): which rule gives a person a level. It wraps its
 * trigger, opens on hover and on keyboard focus, closes with Escape, and reads the sources on first open. On Reset to
 * group it shows the level after reset.
 */
import { useRef, useState, type ReactElement } from 'react';
import { levelOfAttention, type AttentionSources } from '../../../../shared/web/attention';
import { brief } from '../../lib/brief.js';
import { LevelMark } from '../LevelMark.js';
import { Icon } from '../ui/Icon.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip.js';
import { tooltipRows } from './attentionSources.js';

export function AttentionSourceTooltip({
  contactId,
  displayName,
  mode,
  children,
}: {
  contactId: string;
  displayName: string;
  mode: 'current' | 'after-reset';
  children: ReactElement;
}): JSX.Element {
  const [sources, setSources] = useState<AttentionSources | null | 'failed'>(null);
  // The Contact the last request was for: a late answer for another Contact is ignored.
  const asked = useRef<string | null>(null);
  const load = (open: boolean): void => {
    if (!open) {
      // Read again on the next open: a level can change while the page stays mounted.
      asked.current = null;
      return;
    }
    if (asked.current === contactId) return;
    asked.current = contactId;
    void brief()
      .contactAttentionSources(contactId)
      .then(
        (next) => {
          if (asked.current === contactId) setSources(next ?? 'failed');
        },
        () => {
          if (asked.current === contactId) setSources('failed');
        },
      );
  };
  const content = sources && sources !== 'failed' && sources.contactId === contactId ? sources : null;
  const view = content ? tooltipRows(content, mode, displayName) : null;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip onOpenChange={load}>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          className="brief-attention-tip"
          data-testid="attention-source-tooltip"
        >
          {view ? (
            <>
              <p className="brief-attention-tip__title">
                <LevelMark level={levelOfAttention(view.level)} />
                <strong>{view.title}</strong>
              </p>
              <ul className="brief-attention-tip__rows">
                {view.rows.map((row) => (
                  <li
                    key={row.name}
                    className={
                      row.decides
                        ? 'brief-attention-tip__row brief-attention-tip__row--decides'
                        : 'brief-attention-tip__row'
                    }
                    data-decides={row.decides ? 'true' : undefined}
                  >
                    <span>{row.name}</span>
                    <span>{row.level}</span>
                    {row.decides ? <Icon name="check" size={16} aria-label="Decides" /> : <span />}
                  </li>
                ))}
              </ul>
              {view.line ? <p className="brief-attention-tip__line">{view.line}</p> : null}
            </>
          ) : (
            <p className="brief-attention-tip__line">
              {sources === 'failed' ? 'The sources of this level could not be read.' : 'Loading…'}
            </p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
