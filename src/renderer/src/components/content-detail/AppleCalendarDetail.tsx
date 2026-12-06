/**
 * An Apple Calendar occurrence: when it happens in its own time zone (named,
 * never silently converted), which calendar and calendar account hold it,
 * whether Calendar reported it canceled or a complete walk stopped returning
 * it, its series, and who organized and attended with their EventKit statuses.
 * All-day dates are shown as dates and never shift with the Mac's zone.
 *
 * Apple Calendar stores no files, so there is no attachment section, and no
 * link opens the event: its own URL field is shown in import details as text.
 */
import type { AppleCalendarDetail, AppleCalendarParty } from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { DetailHeader, ImportDetails, Parties, type PartyRow } from './DetailParts';
import { formatCalendarWhen, zoneLine } from '../../lib/calendarTime';
import { formatRecordDate } from '../../lib/listDate.js';
import '../../styles/document-event-readers.css';

const ROLE: Record<AppleCalendarParty['role'], string> = { organizer: 'Organizer', attendee: 'Attendee' };
const STATUS: Record<string, string> = {
  accepted: 'accepted',
  declined: 'declined',
  tentative: 'maybe',
  pending: 'no response',
  delegated: 'delegated',
  completed: 'completed',
  'in process': 'in progress',
};

/** One party as a labeled row: the user as Me, anyone else by their Contact, then status, role and kind. */
export function appleCalendarParty(p: AppleCalendarParty): PartyRow {
  const address = p.resource ? (p.name ?? p.address) : p.address;
  const who = p.self ? 'Me' : p.name ? `${p.name} <${address}>` : address;
  const notes = [
    p.status && p.status !== 'unknown' ? (STATUS[p.status] ?? p.status) : null,
    p.participantRole === 'optional' || p.participantRole === 'chair' ? p.participantRole : null,
    p.resource ? (p.participantType === 'room' ? 'room' : 'resource') : null,
  ].filter(Boolean);
  return [
    ROLE[p.role],
    {
      text: who,
      contact: p.contact,
      hint: p.self ? address || null : null,
      note: notes.length ? notes.join(' · ') : null,
    },
  ];
}

/**
 * No Open in Apple Calendar: EventKit gives no link to an event, and the stored `deepLinkUri` is the event's own
 * URL field (a meeting or web page), which must not be offered as the event.
 */
export function AppleCalendarDetailView({ detail }: { detail: AppleCalendarDetail }): JSX.Element {
  const canceled = detail.status === 'canceled';
  const removed = detail.removedAt !== null;
  const zones = detail.floating ? 'No time zone: this event follows this Mac’s time zone.' : zoneLine(detail.when);
  return (
    <article className="source-event-reader source-event-reader--apple">
      <DetailHeader
        source="apple-calendar"
        accountLabel={detail.accountLabel}
        context={detail.context}
        facts={[
          detail.calendar.name,
          canceled ? 'Canceled' : detail.status === 'tentative' ? 'Tentative' : null,
          detail.calendar.subscribed ? 'Subscribed calendar' : null,
          detail.availability !== 'busy' ? detail.availability : null,
        ]}
        title={detail.title || '(No title)'}
        timestamp={detail.timestamp}
        allDay={detail.when.allDay}
      />
      {canceled ? (
        <p className="content-inspector__cancelled" role="note" data-testid="apple-calendar-canceled">
          Canceled: Calendar reported this occurrence canceled
          {detail.cancelledAt ? `, and Brief learned it on ${formatRecordDate(detail.cancelledAt, false)}` : ''}. Its
          last known details are shown.
        </p>
      ) : null}
      {removed ? (
        <p className="content-inspector__cancelled" role="note" data-testid="apple-calendar-removed">
          No longer on the calendar: Brief last saw this occurrence before{' '}
          {formatRecordDate(detail.removedAt as number, false)}. It is kept here, with its last known details.
        </p>
      ) : null}
      <section className="source-event-reader__when" aria-label="When">
        <p className="content-inspector__when" data-testid="apple-calendar-when">
          {formatCalendarWhen(detail.when)}
        </p>
        {zones ? (
          <p className="muted" data-testid="apple-calendar-zones">
            {zones}
          </p>
        ) : null}
      </section>
      {detail.recurrence ? (
        <section data-testid="apple-calendar-recurrence">
          <h2>Recurring event</h2>
          {detail.recurrence.detached ? <p>This occurrence was edited on its own.</p> : null}
          {detail.recurrence.originalStart ? <p>Originally scheduled: {detail.recurrence.originalStart}</p> : null}
          {detail.recurrence.rules ? (
            <ul>
              {detail.recurrence.rules.map((r, i) => (
                <li key={i}>
                  <code>{r}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p>Calendar described this series in a form Brief could not record.</p>
          )}
        </section>
      ) : null}
      {detail.location || detail.structuredLocation ? (
        <div className="source-event-reader__row" data-testid="apple-calendar-location">
          <span className="source-event-reader__row-label">Location</span>
          <span className="source-event-reader__row-value">
            {[detail.structuredLocation, detail.location]
              .filter(Boolean)
              .filter((v, i, all) => all.indexOf(v) === i)
              .join(' · ')}
          </span>
        </div>
      ) : null}
      {detail.participants.length ? (
        <section
          className="source-event-reader__section source-event-reader__attendees"
          data-testid="apple-calendar-attendees"
          aria-label="Attendees"
        >
          <h2>Attendees</h2>
          <Parties rows={detail.participants.map(appleCalendarParty)} />
        </section>
      ) : null}
      {detail.bodyMd || detail.bodyStatus !== 'ok' ? (
        <section
          className="source-event-reader__section source-event-reader__description"
          data-testid="apple-calendar-description"
          aria-label="Description"
        >
          <h2>Description</h2>
          <ContentBody
            bodyMd={detail.bodyMd}
            status={detail.bodyStatus}
            dialect={bodyDialect(detail.source, detail.bodyFormat)}
          />
        </section>
      ) : null}
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
