import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  ConnectorState,
  ContactUpcomingEvent,
  ContactUpcomingOptions,
  ContactUpcomingPage,
} from '../../../../shared/web/types.js';
import { brief } from '../../lib/brief.js';
import { formatCalendarWhen } from '../../lib/calendarTime.js';
import { contentHref } from '../../lib/openContent.js';
import { DrilldownLink } from '../NavigationLink.js';
import { PageControls } from '../PageControls.js';
import { Button } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';
import { sourceName } from './format.js';

type Request = Omit<ContactUpcomingOptions, 'cursor'> & { cursors: string[] };
type AccountState = NonNullable<ConnectorState['accounts']>[number]['state'];
type Result = { request: Request; page: ContactUpcomingPage; accountStates: Map<string, AccountState> };

const firstPage = (limit: Request['limit']): Request => ({
  limit,
  now: Date.now(),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  cursors: [],
});

function heldAccountNote(event: ContactUpcomingEvent, state?: AccountState): string | null {
  switch (state) {
    case 'paused':
      return 'Sync paused, kept locally';
    case 'disconnected-retained':
      return 'Disconnected, kept locally';
    case 'permission-denied':
    case 'reconnect-needed':
    case 'sign-in-needed':
    case 'sign-in-again':
    case 'needs-update':
      return 'Calendar access unavailable, kept locally';
    case 'interrupted':
      return 'Calendar refresh interrupted, kept locally';
    default:
      return event.lastError || event.accountPhase === 'error'
        ? 'Last calendar refresh failed, kept locally'
        : event.accountEnabled
          ? null
          : 'Sync off, kept locally';
  }
}

async function calendarAccountStates(): Promise<Map<string, AccountState>> {
  try {
    const sources = await brief().listConnectorStatus();
    return new Map(
      sources
        .filter((source) => source.id === 'apple-calendar' || source.id === 'google-calendar')
        .flatMap((source) => (source.accounts ?? []).map((account) => [account.id, account.state] as const)),
    );
  } catch {
    return new Map();
  }
}

type Props = {
  contactId: string;
  sourceRevision?: number;
  onOpen?: () => void;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
};

export function ContactUpcomingEvents(props: Props): JSX.Element {
  return <UpcomingEvents key={props.contactId} {...props} />;
}

function UpcomingEvents({
  contactId,
  sourceRevision = 0,
  onOpen,
  collapsed = false,
  onCollapsedChange,
}: Props): JSX.Element | null {
  const heading = useId();
  const content = useId();
  const [request, setRequest] = useState(() => firstPage(1));
  const [result, setResult] = useState<Result | null>(null);
  const [nextEvent, setNextEvent] = useState<ContactUpcomingEvent | null>(null);
  const [failed, setFailed] = useState<Request | null>(null);
  const sequence = useRef(0);
  const start = useCallback((next: Request) => {
    sequence.current++;
    setFailed(null);
    setRequest(next);
  }, []);
  const observedRevision = useRef(sourceRevision);
  useEffect(() => {
    if (observedRevision.current === sourceRevision) return;
    observedRevision.current = sourceRevision;
    start(firstPage(request.limit));
  }, [request.limit, sourceRevision, start]);

  useEffect(() => {
    const ticket = ++sequence.current;
    const { cursors, ...options } = request;
    const cursor = cursors.at(-1);
    // Check the same request again after the readonly reader resolves.
    void brief()
      .listContactUpcomingEvents(contactId, { ...options, ...(cursor === undefined ? {} : { cursor }) })
      .then(
        async (page) => {
          if (sequence.current !== ticket) return;
          setResult((previous) => ({ request, page, accountStates: previous?.accountStates ?? new Map() }));
          if (!request.cursors.length) setNextEvent(page.items[0] ?? null);
          if (!page.items.length) return;
          const accountStates = await calendarAccountStates();
          if (sequence.current === ticket) setResult({ request, page, accountStates });
        },
        () => {
          if (sequence.current === ticket) setFailed(request);
        },
      );
    return () => {
      sequence.current++;
    };
  }, [contactId, request]);

  const loading = result?.request !== request && failed !== request;
  const error = failed === request;
  const items = result?.page.items ?? [];
  if (!loading && !error && !items.length && !request.cursors.length) return null;
  const shown = result?.request ?? request;
  const next = result?.page.nextCursor;
  const expanded = shown.limit === 50;
  const index = shown.cursors.length;
  const eventTime = (event: ContactUpcomingEvent): string => {
    const timeZone = shown.timeZone;
    if (!event.allDay && event.start !== null) {
      const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone });
      const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone });
      if (event.end === null || event.end === event.start)
        return `${date.format(event.start)} · ${time.format(event.start)}`;
      if (date.format(event.start) === date.format(event.end) && event.start < event.end)
        return `${date.format(event.start)} · ${time.formatRange(event.start, event.end)}`;
    }
    return formatCalendarWhen({
      allDay: event.allDay,
      start: event.start,
      end: event.end,
      startDate: event.startDate,
      endDate: event.endDate,
      startZone: timeZone,
      endZone: timeZone,
    });
  };

  return (
    <section className="contact-upcoming" data-testid="contact-upcoming-events" aria-labelledby={heading}>
      <h2 id={heading}>
        {nextEvent && onCollapsedChange ? (
          <button
            type="button"
            className="contact-upcoming__disclosure"
            aria-expanded={!collapsed}
            aria-controls={content}
            onClick={() => onCollapsedChange(!collapsed)}
          >
            <span className="contact-upcoming__summary">
              <span className="contact-upcoming__label">Next event</span>
              {collapsed ? (
                <>
                  <strong>{nextEvent.title || 'Untitled event'}</strong>
                  <span className="contact-upcoming__time">{eventTime(nextEvent)}</span>
                </>
              ) : null}
            </span>
            <Icon name={collapsed ? 'expand_more' : 'expand_less'} />
          </button>
        ) : (
          'Next event'
        )}
      </h2>
      {loading && !result ? <p role="status">Loading upcoming events…</p> : null}
      {error ? (
        <p role="status">
          Could not load upcoming events.{items.length ? ' Showing what was last loaded.' : ''}{' '}
          <Button variant="secondary" size="compact" onClick={() => start({ ...request })}>
            Retry
          </Button>
        </p>
      ) : null}
      <div id={content} hidden={collapsed}>
        {!collapsed && items.length ? (
          <ul className="contact-upcoming__rows" key={index} aria-label="Upcoming events">
            {items.map((event) => {
              const accountNote = heldAccountNote(event, result?.accountStates.get(event.accountId));
              return (
                <li key={event.recordId}>
                  <DrilldownLink className="contact-upcoming__event" to={contentHref(event.recordId)} onClick={onOpen}>
                    <Icon name="event" size={18} />
                    <span className="contact-upcoming__event-copy">
                      <strong>{event.title || 'Untitled event'}</strong>
                      <span>{eventTime(event)}</span>
                      <span>
                        {[
                          sourceName(event.source),
                          ...new Set(
                            event.attendeeParties
                              .filter((party) => !party.resource)
                              .map((party) => (party.self ? 'You' : party.name || party.value)),
                          ),
                        ].join(' · ')}
                      </span>
                      {accountNote ? <span>{accountNote}</span> : null}
                    </span>
                  </DrilldownLink>
                </li>
              );
            })}
          </ul>
        ) : null}
        {!collapsed && expanded ? (
          <PageControls
            index={index}
            pageSize={50}
            rowCount={items.length}
            total={null}
            label="Upcoming events"
            hasPrevious={index > 0}
            hasNext={!!next}
            loading={loading || error}
            onPrevious={() => start({ ...shown, cursors: shown.cursors.slice(0, -1) })}
            onNext={() => next && start({ ...shown, cursors: [...shown.cursors, next] })}
          />
        ) : !collapsed && next ? (
          <Button
            variant="ghost"
            size="compact"
            disabled={loading || error}
            onClick={() => start({ ...shown, limit: 50 })}
          >
            Load more upcoming events
          </Button>
        ) : null}
      </div>
    </section>
  );
}
