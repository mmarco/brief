// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppleCalendarDetail } from '../../../../shared/web/sourceInspection';
import { AppleCalendarDetailView } from './AppleCalendarDetail';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
});

const detail = (over: Partial<AppleCalendarDetail> = {}): AppleCalendarDetail => ({
  id: 'event-a',
  source: 'apple-calendar',
  accountId: 'icloud',
  accountLabel: 'iCloud',
  title: 'Signature review',
  preview: '',
  timestamp: Date.UTC(2026, 9, 15, 18),
  context: 'work',
  bodyMd: 'Review the signed page.',
  bodyStatus: 'ok',
  bodyFormat: 'text',
  enabled: true,
  fields: [{ label: 'Event ID', value: 'event-a' }],
  calendar: { id: 'work', name: 'Work', kind: 'caldav', subscribed: false },
  when: {
    allDay: false,
    start: Date.UTC(2026, 9, 15, 18),
    end: Date.UTC(2026, 9, 15, 19),
    startDate: null,
    endDate: null,
    startZone: 'America/New_York',
    endZone: 'America/New_York',
  },
  floating: false,
  status: 'confirmed',
  cancelledAt: null,
  removedAt: null,
  availability: 'busy',
  recurrence: null,
  participants: [
    {
      role: 'attendee',
      name: 'Anna',
      address: 'anna@example.test',
      self: false,
      resource: false,
      status: 'declined',
      participantRole: 'required',
      participantType: 'person',
      contact: null,
    },
  ],
  location: 'Meeting room 2',
  structuredLocation: null,
  deepLinkUri: null,
  ...over,
});

function mount(value: AppleCalendarDetail): void {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      React.createElement(MemoryRouter, null, React.createElement(AppleCalendarDetailView, { detail: value })),
    ),
  );
}

describe('AppleCalendarDetailView event layout', () => {
  it('orders held time, location, attendee response and description without Google-only actions', () => {
    mount(detail());
    const when = container.querySelector('[data-testid="apple-calendar-when"]');
    const location = container.querySelector('[data-testid="apple-calendar-location"]');
    const attendees = container.querySelector('[data-testid="apple-calendar-attendees"]');
    const description = container.querySelector('[data-testid="apple-calendar-description"]');
    expect(when && location && attendees && description).toBeTruthy();
    expect(when!.compareDocumentPosition(location!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(location!.compareDocumentPosition(attendees!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(attendees!.compareDocumentPosition(description!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(attendees?.textContent).toContain('declined');
    expect(container.textContent).not.toContain('Join meeting');
    expect(container.textContent).not.toContain('Linked files');
    expect(container.querySelector('details.content-inspector__metadata')?.hasAttribute('open')).toBe(false);
  });

  it("offers no Open in button: the stored link is the event's own URL field, not the event", () => {
    mount(detail({ deepLinkUri: 'https://zoom.example.test/j/123' }));
    expect(container.querySelector('.content-detail__open')).toBeNull();
    expect(container.textContent).not.toContain('Open in');
  });

  it('keeps floating time and canceled warnings visible', () => {
    mount(detail({ floating: true, status: 'canceled', cancelledAt: Date.UTC(2026, 9, 14) }));
    expect(container.querySelector('[data-testid="apple-calendar-zones"]')?.textContent).toContain('No time zone');
    expect(container.querySelector('[data-testid="apple-calendar-canceled"]')).toBeTruthy();
  });
});
