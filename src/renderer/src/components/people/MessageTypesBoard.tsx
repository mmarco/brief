/**
 * People › Attention rules › Message types (restructure-people-three-tabs): the six message types as cards in the
 * column of their All-sources level. An open card lists its sources; a source with its own level also shows in
 * "Chosen for one source" under that level. Conversation rules stay reachable below the columns.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  ATTENTION_LABELS,
  ATTENTION_LEVELS,
  MESSAGE_ATTENTION_LABELS,
  type AttentionLevel,
  type AttentionPolicy,
  type MessageAttentionRule,
  type MessageAttentionType,
} from '../../../../shared/web/attention';
import type { InboxSource } from '../../../../shared/web/sourceInspection';
import { brief } from '../../lib/brief.js';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged.js';
import { AttentionConversationRules } from '../attention/AttentionConversationRules.js';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { Button } from '../ui/button.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.js';
import { Icon } from '../ui/Icon.js';
import { messageTypeColumns, messageTypeDescription, sourceLevels } from './messageTypeBoard.js';
import { LevelMenu } from './PeopleBoard.js';

const sourceName = (source: InboxSource): string => CONTENT_SOURCE_LABELS[source] ?? source;

export function MessageTypeBoard({
  toolbarStart,
  notice,
  onSaved,
}: {
  toolbarStart: ReactNode;
  notice: ReactNode;
  onSaved(text: string, undo: () => Promise<string | null>): void;
}): JSX.Element {
  const [policy, setPolicy] = useState<AttentionPolicy | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A refused save: it stays on screen while the board reloads, which clears only a load failure.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [open, setOpen] = useState<ReadonlySet<MessageAttentionType>>(new Set());
  const [conversations, setConversations] = useState(false);
  useEffect(() => {
    let live = true;
    void brief(policy ? 'background' : 'foreground')
      .attentionPolicy()
      .then(
        (next) => {
          if (!live) return;
          setPolicy(next);
          setError(null);
        },
        (err: unknown) => {
          if (live) setError(err instanceof Error ? err.message : String(err));
        },
      );
    return () => {
      live = false;
    };
  }, [generation]);
  const reload = useCallback(() => setGeneration((n) => n + 1), []);
  useSourceDataChanged(reload);

  /** The level a type or one of its sources has now, read fresh: an Undo never overwrites a newer value. */
  const current = async (type: MessageAttentionType, source: InboxSource | 'all'): Promise<AttentionLevel | null> => {
    const rule = (await brief().attentionPolicy()).messages.find((entry) => entry.type === type);
    if (!rule) return null;
    return source === 'all' ? rule.level : (rule.overrides[source] ?? null);
  };
  const save = async (
    type: MessageAttentionType,
    source: InboxSource | 'all',
    before: AttentionLevel | null,
    after: AttentionLevel | null,
  ): Promise<void> => {
    const what =
      source === 'all' ? MESSAGE_ATTENTION_LABELS[type] : `${MESSAGE_ATTENTION_LABELS[type]} in ${sourceName(source)}`;
    try {
      await brief().setMessageAttention(type, source, after);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      reload();
      return;
    }
    setSaveError(null);
    reload();
    onSaved(
      after === null ? `${what} follows all sources again.` : `${what} is moved to ${ATTENTION_LABELS[after]}.`,
      async () => {
        if ((await current(type, source)) !== after) {
          reload();
          return `${what} changed after that, so nothing was undone. The board shows the current state.`;
        }
        await brief().setMessageAttention(type, source, before);
        reload();
        return null;
      },
    );
  };
  const columns = policy ? messageTypeColumns(policy) : null;
  const toggle = (type: MessageAttentionType): void =>
    setOpen((now) => {
      const next = new Set(now);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  const card = (rule: MessageAttentionRule): JSX.Element => {
    const expanded = open.has(rule.type);
    const levels = sourceLevels(rule);
    const differing = levels.filter((entry) => entry.differs);
    const name = MESSAGE_ATTENTION_LABELS[rule.type];
    return (
      <article
        key={rule.type}
        className={expanded ? 'brief-board__card brief-board__card--open' : 'brief-board__card'}
        data-message-card={rule.type}
      >
        <div className="brief-board__card-head brief-board__card-head--tall">
          <button
            type="button"
            className="brief-board__card-toggle"
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Hide' : 'Show'} ${name}`}
            onClick={() => toggle(rule.type)}
          >
            <Icon name={expanded ? 'expand_more' : 'chevron_right'} size={18} />
            <span className="brief-board__card-name">
              <strong>{name}</strong>
              <span className="brief-board__card-text">{messageTypeDescription(rule.type)}</span>
            </span>
          </button>
          {differing.length ? (
            <span className="brief-board__count" data-testid="message-differs">
              {differing.length} {differing.length === 1 ? 'source differs' : 'sources differ'}
            </span>
          ) : null}
        </div>
        {expanded ? (
          <>
            <ul className="brief-board__sources" aria-label={`${name} by source`}>
              {levels.map((entry) => (
                <li
                  key={entry.source}
                  className={entry.differs ? 'brief-board__source brief-board__source--differs' : 'brief-board__source'}
                >
                  <span>{sourceName(entry.source)}</span>
                  <span>{ATTENTION_LABELS[entry.level]}</span>
                </li>
              ))}
            </ul>
            <div className="brief-board__card-foot">
              <LevelMenu
                name={name}
                current={rule.level}
                onChoose={(next) => void save(rule.type, 'all', rule.level, next)}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="compact" aria-label={`One source for ${name}`}>
                    <Icon name="add" size={16} />
                    One source
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" aria-label={`Set one source for ${name}`}>
                  {levels.map((entry) => (
                    <div key={entry.source} role="group" aria-label={sourceName(entry.source)}>
                      <DropdownMenuLabel>{sourceName(entry.source)}</DropdownMenuLabel>
                      {ATTENTION_LEVELS.filter((level) => level !== entry.level).map((level) => (
                        <DropdownMenuItem
                          key={level}
                          onSelect={() =>
                            void save(
                              rule.type,
                              entry.source,
                              rule.overrides[entry.source] ?? null,
                              level === rule.level ? null : level,
                            )
                          }
                        >
                          {sourceName(entry.source)}: {ATTENTION_LABELS[level]}
                        </DropdownMenuItem>
                      ))}
                    </div>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </>
        ) : null}
      </article>
    );
  };
  return (
    <div className="brief-board" data-testid="message-type-board">
      <div className="brief-people__toolbar brief-people__toolbar--tabs brief-board__toolbar">{toolbarStart}</div>
      <p className="brief-people__intro brief-board__intro">
        Every kind of message lands in one column. Never here mutes the message from anyone. One source can sit in a
        different column from the rest.
      </p>
      {notice}
      {(saveError ?? error) ? (
        <p role="alert" className="brief-people__notice">
          Message types could not be saved or loaded: {saveError ?? error}{' '}
          <Button
            variant="ghost"
            size="compact"
            onClick={() => {
              setSaveError(null);
              reload();
            }}
          >
            Retry
          </Button>
        </p>
      ) : null}
      {columns ? (
        <div className="brief-board__columns">
          {ATTENTION_LEVELS.map((level) => (
            <section
              key={level}
              className="brief-board__column"
              aria-labelledby={`types-${level}`}
              data-board-column={level}
            >
              <header className="brief-board__column-head">
                <h2 id={`types-${level}`} className="brief-board__column-title">
                  {ATTENTION_LABELS[level]}
                </h2>
                <span className="brief-board__count" data-testid="board-column-count">
                  {columns[level].cards.length} {columns[level].cards.length === 1 ? 'kind' : 'kinds'}
                </span>
              </header>
              {columns[level].cards.map(card)}
              {columns[level].sources.length ? (
                <div className="brief-board__chosen" data-chosen-source-block={level}>
                  <div className="brief-board__chosen-head">
                    <h3 className="brief-board__chosen-title">Chosen for one source</h3>
                    <span className="brief-board__count">{columns[level].sources.length}</span>
                  </div>
                  <ul className="brief-board__chosen-list">
                    {columns[level].sources.map((entry) => {
                      const name = `${MESSAGE_ATTENTION_LABELS[entry.type]} in ${sourceName(entry.source)}`;
                      const typeLevel = policy!.messages.find((rule) => rule.type === entry.type)!.level;
                      return (
                        <li key={`${entry.type}:${entry.source}`} className="brief-board__chosen-row">
                          <div className="brief-board__person">
                            <span className="brief-board__person-name">{name}</span>
                          </div>
                          <div className="brief-board__person-actions">
                            <LevelMenu
                              name={name}
                              current={entry.level}
                              onChoose={(next) =>
                                void save(entry.type, entry.source, entry.level, next === typeLevel ? null : next)
                              }
                            />
                            <Button
                              variant="ghost"
                              size="compact"
                              aria-label={`Reset ${name} to all sources`}
                              onClick={() => void save(entry.type, entry.source, entry.level, null)}
                            >
                              <Icon name="undo" size={16} />
                              Reset to all sources
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </section>
          ))}
        </div>
      ) : error ? null : (
        <p role="status" className="brief-people__empty">
          Loading message types…
        </p>
      )}
      <div className="brief-board__conversations">
        <Button
          variant="ghost"
          size="compact"
          aria-expanded={conversations}
          onClick={() => setConversations(!conversations)}
          data-testid="conversation-rules-toggle"
        >
          <Icon name={conversations ? 'expand_more' : 'chevron_right'} size={16} />
          Conversation rules
        </Button>
        {conversations ? <AttentionConversationRules /> : null}
      </div>
    </div>
  );
}
