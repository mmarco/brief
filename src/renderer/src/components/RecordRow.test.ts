/** RecordRow: the one two-line row (D110) for Inbox, Content and Search. */
import { describe, expect, test } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecordRowContent, recordRowClass } from './RecordRow.js';

const row = (props: Partial<React.ComponentProps<typeof RecordRowContent>> = {}): string =>
  renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement(RecordRowContent, {
        source: 'gmail',
        lead: 'Q3 launch sync',
        excerpt: 'Can we move it?',
        label: 'Gmail',
        where: 'me@example.com',
        people: 'Anna Lopez',
        date: '11:38 PM',
        ...props,
      }),
    ),
  );

describe('RecordRow', () => {
  test('line 1 is the lead and the excerpt; line 2 is source › where · people, then the date', () => {
    const html = row();
    expect(html).toMatch(/search-row__line1.*Q3 launch sync.*— .*Can we move it\?/s);
    expect(html).toMatch(/search-row__line2.*Gmail.*›.*me@example\.com.*·.*Anna Lopez.*11:38 PM/s);
  });
  test('without a lead the excerpt has no separator, and empty parts are left out', () => {
    const html = row({ lead: null, where: null, people: null, date: '' });
    expect(html).not.toContain('— ');
    expect(html).not.toContain('search-row__chevron');
    expect(html).not.toContain('search-row__people');
    expect(html).not.toContain('search-row__ts');
  });
  test('badges sit on line 2 before the date', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        RecordRowContent,
        { source: 'imessage', lead: 'Ana', label: 'Messages', date: 'Yesterday' },
        React.createElement('span', { className: 'search-row__badge' }, 'Sent'),
      ),
    );
    expect(html.indexOf('Sent')).toBeLessThan(html.indexOf('Yesterday'));
  });
  test('only the selected row carries the rule class; highlight and density are separate states', () => {
    expect(recordRowClass({})).toBe('search-row search-row--content record-row');
    expect(recordRowClass({ selected: true })).toContain('record-row--selected');
    expect(recordRowClass({ highlighted: true, dense: true })).toBe(
      'search-row search-row--content record-row search-row--dense search-row--highlighted',
    );
    expect(recordRowClass({}, 'search-row--online')).toMatch(/ search-row--online$/);
  });
});
