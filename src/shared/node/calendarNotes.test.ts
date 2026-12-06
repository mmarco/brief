import { describe, expect, it } from 'vitest';
import { calendarNotesFormat, calendarNotesText } from './calendarNotes.js';

describe('calendar notes rule', () => {
  it('classifies descriptions with line structure as html, everything else as text', () => {
    expect(calendarNotesFormat('<p>Agenda</p><ul><li>One</li></ul>')).toBe('html');
    expect(calendarNotesFormat('Line one<br>Line two')).toBe('html');
    expect(calendarNotesFormat('Plain notes\nsecond line')).toBe('text');
    expect(calendarNotesFormat('Join <a href="https://example.test">here</a>\nthen wait')).toBe('text');
    expect(calendarNotesFormat('a < b and c > d')).toBe('text');
    expect(calendarNotesFormat('')).toBe('text');
  });
  it('renders the same text Apple Calendar did before the move', () => {
    expect(calendarNotesText('Plain\nlines')).toBe('Plain\nlines');
    expect(calendarNotesText('Join <a href="https://example.test">here</a>\nthen wait')).toBe(
      'Join [here](https://example.test)\nthen wait',
    );
  });
});
