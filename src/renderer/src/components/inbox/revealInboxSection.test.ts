// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { revealInboxSection } from './revealInboxSection';

afterEach(() => {
  vi.restoreAllMocks();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  delete (window as Partial<Window>).matchMedia;
  document.body.replaceChildren();
});

// Value: protects=the reveal scroll is instant under reduced motion (add-inbox-priorities D11);
// fails_when=reduced motion still gets the pane's own behavior; why_new=add-inbox-priorities 6.5
test('the reveal scroll is instant under reduced motion', () => {
  document.body.innerHTML =
    '<div class="brief-inbox__prioritized"><section><div class="brief-inbox__bucket-head"><h2>For your information</h2></div><ol><li>row</li></ol></section></div>';
  const calls: unknown[] = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(options?: unknown) {
      calls.push(options);
    },
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }),
  });
  // The pane keeps jsdom's empty rect at 0; the first row lies below it, out of view.
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.tagName === 'LI' ? ({ top: 900, bottom: 960 } as DOMRect) : rect.call(this);
  });
  expect(revealInboxSection(document.querySelector('ol')!)).toBe(true);
  expect(calls).toEqual([{ block: 'start', behavior: 'instant' }]);
});

// Value: protects=the pinned header gets its sticky position back after the reveal scroll (add-inbox-priorities D11);
// fails_when=the inline `position: static` stays on the header, also when scrollIntoView throws; why_new=fix-B
test.each([
  ['returns', false],
  ['throws', true],
])('the header is static during the scroll and has no inline position after it, when the scroll %s', (_, throws) => {
  document.body.innerHTML =
    '<div class="brief-inbox__prioritized"><section><div class="brief-inbox__bucket-head"><h2>For your information</h2></div><ol><li>row</li></ol></section></div>';
  const header = document.querySelector<HTMLElement>('.brief-inbox__bucket-head')!;
  const during: string[] = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      during.push(this.style.position);
      if (throws) throw new Error('scroll failed');
    },
  });
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.tagName === 'LI' ? ({ top: 900, bottom: 960 } as DOMRect) : rect.call(this);
  });
  const list = document.querySelector('ol')!;
  if (throws) expect(() => revealInboxSection(list)).toThrow('scroll failed');
  else expect(revealInboxSection(list)).toBe(true);
  expect(during).toEqual(['static']);
  expect(header.style.getPropertyValue('position')).toBe('');
  expect(header.getAttribute('style') ?? '').not.toContain('position');
});
