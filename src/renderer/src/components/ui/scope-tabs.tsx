/**
 * Scope tabs (docs/DESIGN.md "Switches"): the same list narrowed by source or
 * collection (Search's sources, Content's sources, a Contact's conversation).
 * Body bold labels with a Mono count and a 2px Ink underline on the active
 * tab. A tablist: Left/Right and Home/End move to a tab and choose it.
 */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/classNames';
import './ui.css';

export interface ScopeTab<T extends string> {
  id: T;
  label: ReactNode;
  /** Already formatted; a count is a record or keyword count, never decoration. */
  count?: ReactNode;
  testId?: string | undefined;
  countTestId?: string | undefined;
}

export function ScopeTabs<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
  idPrefix,
  controls,
  describedBy,
  className,
  tabClassName,
  activeClassName,
  testId,
}: {
  label: string;
  tabs: ReadonlyArray<ScopeTab<T>>;
  selected: T | null;
  onSelect(id: T): void;
  idPrefix?: string | undefined;
  controls?: string | undefined;
  describedBy?: string | undefined;
  className?: string | undefined;
  /** Extra classes kept for a caller's existing selectors. */
  tabClassName?: string | undefined;
  activeClassName?: string | undefined;
  testId?: string | undefined;
}): JSX.Element {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const choose = (id: T): void => {
    refs.current.get(id)?.focus();
    if (id !== selected) onSelect(id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) return;
    const at = tabs.findIndex((tab) => tab.id === selected);
    const next =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : null;
    if (next === null || !tabs.length) return;
    e.preventDefault();
    choose(tabs[(next + tabs.length) % tabs.length]!.id);
  };
  const focusable = tabs.some((tab) => tab.id === selected) ? selected : tabs[0]?.id;
  return (
    <div
      role="tablist"
      aria-label={label}
      aria-describedby={describedBy}
      className={cn('brief-scope-tabs', className)}
      data-testid={testId}
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const active = tab.id === selected;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            ref={(node) => {
              if (node) refs.current.set(tab.id, node);
              else refs.current.delete(tab.id);
            }}
            id={idPrefix ? `${idPrefix}-${tab.id}` : undefined}
            aria-selected={active}
            aria-controls={controls}
            tabIndex={tab.id === focusable ? 0 : -1}
            data-testid={tab.testId}
            className={cn(
              'brief-scope-tab',
              tabClassName,
              active ? cn('brief-scope-tab--active', activeClassName) : '',
            )}
            onClick={() => choose(tab.id)}
          >
            {tab.label}
            {/* A real space, so the tab's name reads "Mail 6" (flex layout ignores it). */}
            {tab.count !== undefined && tab.count !== null ? (
              <>
                {' '}
                <span className="brief-scope-tab__count" data-testid={tab.countTestId}>
                  {tab.count}
                </span>
              </>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
