import { InlineAction } from '../ui/button';
/**
 * A Google Calendar occurrence: when it happens in its own time zone (named,
 * never silently converted), its calendar, whether Google cancelled it, its
 * series, who organized and attended with their responses, and its links.
 * All-day dates are shown as dates and never shift with the Mac's zone.
 */
import type { CalendarParty, GoogleCalendarDetail } from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { DetailHeader, ImportDetails, OpenInSource, Parties, type PartyRow } from './DetailParts';
import { AttachmentFilenameButton } from './AttachmentFilenameButton';
import '../../styles/document-event-readers.css';
import { formatCalendarWhen, zoneLine } from '../../lib/calendarTime';
import { formatRecordDate } from '../../lib/listDate.js';
import { httpsLink } from '../../lib/externalLink';

export { formatCalendarWhen, zoneLine } from '../../lib/calendarTime';

const ROLE: Record<CalendarParty['role'], string> = {
  organizer: 'Organizer',
  creator: 'Created by',
  attendee: 'Attendee',
};
const RESPONSE: Record<string, string> = {
  accepted: 'accepted',
  declined: 'declined',
  tentative: 'maybe',
  needsAction: 'no response',
};
/** One party as a labeled row: the user as Me, anyone else by their Contact, then response, optional, room, comment and guests. */
export function calendarParty(p: CalendarParty): PartyRow {
  const who = p.self ? 'Me' : p.name ? `${p.name} <${p.address}>` : p.address;
  const notes = [
    p.response ? (RESPONSE[p.response] ?? p.response) : null,
    p.optional ? 'optional' : null,
    p.resource ? 'room' : null,
    p.additionalGuests ? `+${p.additionalGuests} guests` : null,
    p.comment ? `“${p.comment}”` : null,
  ].filter(Boolean);
  return [
    ROLE[p.role],
    {
      text: who,
      contact: p.contact,
      hint: p.self ? p.address || null : null,
      note: notes.length ? notes.join(' · ') : null,
    },
  ];
}

export function GoogleCalendarDetailView({
  detail,
  onOpenExternal,
}: {
  detail: GoogleCalendarDetail;
  onOpenExternal: (uri: string) => void;
}): JSX.Element {
  const cancelled = detail.status === 'cancelled';
  const zones = zoneLine(detail.when);
  return (
    <article className="source-event-reader source-event-reader--google">
      <DetailHeader
        source="google-calendar"
        accountLabel={detail.accountLabel}
        context={detail.context}
        facts={[
          detail.calendar.name,
          cancelled ? 'Cancelled' : detail.status === 'tentative' ? 'Tentative' : null,
          detail.eventType !== 'default' ? detail.eventType : null,
        ]}
        title={detail.title || '(No title)'}
        timestamp={detail.timestamp}
        allDay={detail.when.allDay}
      />
      {cancelled ? (
        <p className="content-inspector__cancelled" role="note" data-testid="calendar-cancelled">
          Cancelled: Google reported this occurrence cancelled
          {detail.cancelledAt ? `, and Brief learned it on ${formatRecordDate(detail.cancelledAt, false)}` : ''}. Its
          last known details are shown.
        </p>
      ) : null}
      <section className="source-event-reader__when" aria-label="When">
        <p className="content-inspector__when" data-testid="calendar-when">
          {formatCalendarWhen(detail.when)}
        </p>
        {zones ? (
          <p className="muted" data-testid="calendar-zones">
            {zones}
          </p>
        ) : null}
      </section>
      {detail.recurrence ? (
        <section data-testid="calendar-recurrence">
          <h2>Recurring event</h2>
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
            <p>Google did not return this series' rules.</p>
          )}
        </section>
      ) : null}
      {detail.location ? (
        <div className="source-event-reader__row" data-testid="calendar-location">
          <span className="source-event-reader__row-label">Location</span>
          <span className="source-event-reader__row-value">{detail.location}</span>
        </div>
      ) : null}
      {detail.conference ? (
        <div className="source-event-reader__row" data-testid="calendar-conference">
          <span className="source-event-reader__row-label">Meeting</span>
          <span className="source-event-reader__row-value">
            {detail.conference.name ?? 'Conference'}{' '}
            {httpsLink(detail.conference.uri) ? (
              <InlineAction type="button" onClick={() => onOpenExternal(detail.conference!.uri)}>
                Join
              </InlineAction>
            ) : (
              <span>{detail.conference.uri}</span>
            )}
          </span>
        </div>
      ) : null}
      {detail.participants.length || detail.attendeesOmitted ? (
        <section
          className="source-event-reader__section source-event-reader__attendees"
          data-testid="calendar-attendees"
          aria-label="Attendees"
        >
          <h2>Attendees</h2>
          <Parties rows={detail.participants.map(calendarParty)} />
          {detail.attendeesOmitted ? (
            <p className="muted" data-testid="calendar-attendees-omitted">
              Google left some attendees out of this event, so the list above is not complete.
            </p>
          ) : null}
        </section>
      ) : null}
      {detail.bodyMd || detail.bodyStatus !== 'ok' ? (
        <section
          className="source-event-reader__section source-event-reader__description"
          data-testid="calendar-description"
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
      {detail.attachments.length ? (
        <section className="source-event-reader__section">
          <h2>Linked files</h2>
          <ul className="content-inspector__attachments" data-testid="calendar-attachments">
            {detail.attachments.map((a, i) => (
              <li key={i}>
                {httpsLink(a.url) ? (
                  <AttachmentFilenameButton
                    filename={a.title || 'Untitled file'}
                    size={null}
                    onActivate={() => onOpenExternal(a.url)}
                  />
                ) : (
                  <span>
                    {a.title || 'Untitled file'} · {a.url}
                  </span>
                )}
                {a.mimeType ? <span> · {a.mimeType}</span> : null}
              </li>
            ))}
          </ul>
          <p className="muted">Links to Google Drive files. Brief does not download them.</p>
        </section>
      ) : null}
      <OpenInSource uri={httpsLink(detail.deepLinkUri)} source="google-calendar" onOpen={onOpenExternal} />
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
