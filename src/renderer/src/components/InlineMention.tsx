/**
 * The selected Contact as an inline chip in a native Search or Ask field
 * (inline-contact-mention-pill, design D1-D4). The field keeps its native
 * <input> or <textarea>; its value holds the mention token at the Contact's
 * offset, and an opaque chip is drawn over the token's measured box.
 * Consumers keep `value` (the text without the token) and a DraftContact.
 *
 *   value + contact ─▶ mentionLayout ─▶ field value (token at offset)
 *   native edit ─▶ reconcileMentionEdit ─▶ onChange(value, contact | null)
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import {
  cleanMentionText,
  contactQueryAt,
  fitMentionPad,
  MENTION_PAD,
  mentionLayout,
  mentionToken,
  reconcileMentionEdit,
  snapMentionSelection,
  type DraftContact,
  type MentionRange,
} from '../lib/contactMention.js';
import { ContactMentionChip, useContactMentionPicker, type ContactMentionPicker } from './ContactMentionPicker.js';
import { ContactProfileHover } from './ContactProfileHover.js';

type Field = HTMLInputElement | HTMLTextAreaElement;

export interface InlineMentionOptions<T extends Field> {
  field: RefObject<T>;
  /** The field text without the mention token. */
  value: string;
  contact: DraftContact | null | undefined;
  /** Always names the Contact: a DraftContact, or null for none. */
  onChange(value: string, contact: DraftContact | null): void;
  isComposing?(): boolean;
  /** The chip's text when it differs from `@label`, e.g. "Contact unavailable". */
  chipLabel?: string | undefined;
}

export interface InlineMention<T extends Field> {
  /** The native field's value: the text with the token at the Contact's offset. */
  display: string;
  onChange(event: ChangeEvent<T>): void;
  /** Reads the field again, e.g. at compositionend; never treats the token text as typed text. */
  sync(field: T, composing?: boolean): void;
  onSelect(event: SyntheticEvent<T>): void;
  /** Copy and cut put `@Full Name` on the clipboard, never the token's spacing characters. */
  onCopy(event: ClipboardEvent<T>): void;
  onCut(event: ClipboardEvent<T>): void;
  /** Call before the field's own key handling; true means the key was used. */
  onKeyDown(event: KeyboardEvent<T>): boolean;
  /** The chip layer. Render it after the field inside the field's positioned parent. */
  overlay: JSX.Element | null;
  picker: ContactMentionPicker;
}

interface Box {
  left: number;
  top: number;
  width: number;
}

const CHIP_HEIGHT = 22;
const COPIED_STYLES = [
  'boxSizing',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontStretch',
  'fontFeatureSettings',
  'letterSpacing',
  'lineHeight',
  'textTransform',
  'textIndent',
  'wordSpacing',
  'tabSize',
  'textAlign',
  'direction',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
] as const;

/** Where `[start, end)` of `text` lays out in `field`, relative to the field's padding box. */
function measureRange(field: Field, text: string, range: MentionRange): Box | null {
  const host = field.parentElement;
  if (!host || typeof window === 'undefined') return null;
  const style = window.getComputedStyle(field);
  const mirror = document.createElement('div');
  for (const name of COPIED_STYLES) mirror.style[name] = style[name];
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.top = '0';
  mirror.style.left = '0';
  mirror.style.border = '0';
  mirror.style.boxSizing = 'border-box';
  mirror.style.width = `${field.clientWidth}px`;
  mirror.style.whiteSpace = field instanceof HTMLTextAreaElement ? 'pre-wrap' : 'pre';
  mirror.style.overflowWrap = 'break-word';
  mirror.setAttribute('aria-hidden', 'true');
  mirror.append(document.createTextNode(text.slice(0, range.start)));
  const marked = document.createElement('span');
  marked.textContent = text.slice(range.start, range.end) || '​';
  mirror.append(marked, document.createTextNode(text.slice(range.end)));
  host.append(mirror);
  try {
    const origin = mirror.getBoundingClientRect();
    const rect = marked.getClientRects()[0];
    if (!rect || (rect.width === 0 && rect.height === 0 && range.end > range.start)) return null;
    const left = rect.left - origin.left - field.scrollLeft;
    const top =
      field instanceof HTMLTextAreaElement
        ? rect.top - origin.top - field.scrollTop + (rect.height - CHIP_HEIGHT) / 2
        : (field.clientHeight - CHIP_HEIGHT) / 2;
    return { left, top, width: rect.width };
  } finally {
    mirror.remove();
  }
}

export function useInlineMention<T extends Field>({
  field,
  value,
  contact,
  onChange,
  isComposing,
  chipLabel,
}: InlineMentionOptions<T>): InlineMention<T> {
  const contactId = contact?.contactId;
  const label = contact?.label;
  const offset = contact?.offset;
  // The token's figure-space count, fitted to the measured chip for this label (fitMentionPad).
  const [fitted, setFitted] = useState<{ label: string; pad: number } | null>(null);
  const pad = fitted && fitted.label === label ? fitted.pad : MENTION_PAD;
  const layout = useMemo(
    () =>
      mentionLayout(
        value,
        contactId !== undefined && label !== undefined && offset !== undefined ? { contactId, label, offset } : null,
        pad,
      ),
    [value, contactId, label, offset, pad],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const contactRef = useRef(contact);
  contactRef.current = contact;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  /** Where the caret goes once the field shows the change; a pick waits until its token is shown. */
  const pendingCaret = useRef<{ at: number; afterToken: boolean } | null>(null);
  /** The selection before the next edit: it tells which side of the chip an edit is on. */
  const lastSelection = useRef<MentionRange | null>(null);
  /** The token and Contact last removed by editing, so a native undo can bring the chip back. */
  const lastRemoved = useRef<{ token: string; contact: DraftContact } | null>(null);
  const [selected, setSelected] = useState(false);
  /** The token's measured box, with the field text it was measured for. */
  const [box, setBox] = useState<(Box & { display: string }) | null>(null);
  const [anchorX, setAnchorX] = useState<number | undefined>(undefined);
  const [measureTick, setMeasureTick] = useState(0);
  const chipRef = useRef<HTMLDivElement>(null);
  /** The selection to put back after the token's length changes under it (a fitted pad). */
  const keepSelection = useRef<MentionRange | null>(null);

  const picker = useContactMentionPicker(
    field,
    (text, picked) => {
      // The picked text still holds any earlier token: one Contact per field, so the new one replaces it.
      const { display, token } = layoutRef.current;
      let next = text;
      let at = picked.offset;
      if (token) {
        const old = display.slice(token.start, token.end);
        const index = next.indexOf(old);
        if (index >= 0) {
          next = next.slice(0, index) + next.slice(index + old.length);
          if (index < at) at -= old.length;
        }
      }
      pendingCaret.current = { at: at + mentionToken(picked.label, pad).length, afterToken: true };
      lastRemoved.current = null;
      onChangeRef.current(cleanMentionText(next), { ...picked, offset: at });
    },
    { anchorX },
  );

  // Put the caret after a newly placed token, or at a removed token's place, once the field shows it.
  useLayoutEffect(() => {
    const el = field.current;
    const pending = pendingCaret.current;
    if (!el || pending === null || (pending.afterToken && !layout.token)) return;
    pendingCaret.current = null;
    const at = pending.afterToken && layout.token ? layout.token.end : Math.min(pending.at, el.value.length);
    el.setSelectionRange(at, at);
    lastSelection.current = { start: at, end: at };
  }, [field, layout]);

  // A fitted pad changes the field's value under the caret: keep the caret where it was.
  useLayoutEffect(() => {
    const el = field.current;
    const kept = keepSelection.current;
    if (!el || !kept) return;
    keepSelection.current = null;
    el.setSelectionRange(Math.min(kept.start, el.value.length), Math.min(kept.end, el.value.length));
    lastSelection.current = kept;
  }, [field, layout]);

  // Measure the token's box: after each value change, resize, scroll and font load.
  useLayoutEffect(() => {
    const el = field.current;
    const token = layout.token;
    const measured = el && token ? measureRange(el, layout.display, token) : null;
    setBox(measured ? { ...measured, display: layout.display } : null);
  }, [field, layout, measureTick]);

  // Fit the token to the chip: the chip's controls plus its label's full width, to within 1 figure space.
  useLayoutEffect(() => {
    const el = field.current;
    const chip = chipRef.current?.querySelector<HTMLElement>('.contact-mention-chip');
    const text = chip?.firstElementChild as HTMLElement | null | undefined;
    const token = layout.token;
    // A box measured for an earlier text would apply a pad change twice.
    if (!el || !box || box.display !== layout.display || !chip || !text || !token || label === undefined) return;
    const figures = measureRange(el, '\u2007\u2007\u2007\u2007', { start: 0, end: 4 });
    const next = fitMentionPad({
      pad,
      tokenWidth: box.width,
      neededWidth: chip.offsetWidth - text.clientWidth + naturalWidth(text),
      figureWidth: (figures?.width ?? 0) / 4,
    });
    if (next === pad) return;
    if (document.activeElement === el) {
      const shift = (at: number): number => (at >= token.end ? at + next - pad : Math.min(at, token.start));
      keepSelection.current = { start: shift(el.selectionStart ?? 0), end: shift(el.selectionEnd ?? 0) };
    }
    setFitted({ label, pad: next });
  }, [field, box, layout.display, layout.token, label, pad]);

  useEffect(() => {
    const el = field.current;
    if (!el || !layout.token) return undefined;
    const remeasure = (): void => setMeasureTick((tick) => tick + 1);
    el.addEventListener('scroll', remeasure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure);
    observer?.observe(el);
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) remeasure();
    });
    return () => {
      live = false;
      el.removeEventListener('scroll', remeasure);
      observer?.disconnect();
    };
  }, [field, layout.token]);

  const composing = useCallback(() => isComposing?.() === true, [isComposing]);

  const sync = useCallback(
    (el: T, composingNow = false) => {
      const next = el.value;
      const { display, token } = layoutRef.current;
      const current = contactRef.current;
      const before = lastSelection.current ?? undefined;
      lastSelection.current = null;
      setSelected(false);
      if (!token || !current) {
        const removed = lastRemoved.current;
        const index = removed ? next.indexOf(removed.token) : -1;
        if (removed && index >= 0) {
          // A native undo brought the removed token back: bring its Contact back with it.
          lastRemoved.current = null;
          pendingCaret.current = { at: index + removed.token.length, afterToken: true };
          onChangeRef.current(next.slice(0, index) + next.slice(index + removed.token.length), {
            ...removed.contact,
            offset: index,
          });
        } else {
          const clean = cleanMentionText(next);
          if (clean !== next) {
            const caret = el.selectionStart ?? next.length;
            pendingCaret.current = { at: cleanMentionText(next.slice(0, caret)).length, afterToken: false };
          }
          onChangeRef.current(clean, null);
        }
      } else {
        const edit = reconcileMentionEdit(display, next, token, before);
        if (edit.offset === null) {
          lastRemoved.current = { token: display.slice(token.start, token.end), contact: current };
          // Put the caret after the typed text, where the chip was, in the shorter text.
          pendingCaret.current = { at: edit.caret ?? token.start, afterToken: false };
          onChangeRef.current(cleanMentionText(edit.value), null);
        } else {
          onChangeRef.current(edit.value, { ...current, offset: edit.offset });
        }
      }
      picker.inspect(el, composingNow);
      const caret = el.selectionStart ?? next.length;
      const query = composingNow ? null : contactQueryAt(next, caret);
      setAnchorX(query ? anchorFor(el, next, query.start) : undefined);
    },
    [picker],
  );

  const handleChange = useCallback(
    (event: ChangeEvent<T>) =>
      sync(event.currentTarget, composing() || (event.nativeEvent as InputEvent).isComposing === true),
    [composing, sync],
  );

  const handleSelect = useCallback((event: SyntheticEvent<T>) => {
    const el = event.currentTarget;
    const token = layoutRef.current.token;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    const previous = lastSelection.current;
    if (!token) {
      lastSelection.current = { start, end };
      return;
    }
    // The caret came from the right when it moved left: it stops on the chip's left edge.
    const direction = previous && (start < previous.start || end < previous.end) ? 'backward' : 'forward';
    const snapped = snapMentionSelection(start, end, token, direction);
    if (snapped.start !== start || snapped.end !== end)
      el.setSelectionRange(snapped.start, snapped.end, el.selectionDirection ?? 'none');
    lastSelection.current = snapped;
    setSelected(snapped.start === token.start && snapped.end === token.end);
  }, []);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<T>): boolean => {
      if (composing() || event.nativeEvent.isComposing) return false;
      const el = event.currentTarget;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? start;
      lastSelection.current = { start, end };
      const token = layoutRef.current.token;
      if (!token || event.metaKey || event.ctrlKey || event.altKey) return false;
      if (start !== end) return false;
      const selectToken = (): true => {
        event.preventDefault();
        el.setSelectionRange(token.start, token.end);
        lastSelection.current = { start: token.start, end: token.end };
        setSelected(true);
        return true;
      };
      const moveTo = (at: number): true => {
        event.preventDefault();
        el.setSelectionRange(at, at);
        lastSelection.current = { start: at, end: at };
        return true;
      };
      if (event.key === 'Backspace' && start === token.end) return selectToken();
      if (event.key === 'Delete' && start === token.start) return selectToken();
      if (event.shiftKey) return false;
      if (event.key === 'ArrowRight' && start === token.start) return moveTo(token.end);
      if (event.key === 'ArrowLeft' && start === token.end) return moveTo(token.start);
      return false;
    },
    [composing],
  );

  const remove = useCallback(() => {
    const { token } = layoutRef.current;
    if (!token) return;
    const at = token.start;
    // The chip sat between two spaces: keep one.
    const next = value[at - 1] === ' ' && value[at] === ' ' ? value.slice(0, at) + value.slice(at + 1) : value;
    pendingCaret.current = { at, afterToken: false };
    lastRemoved.current = null;
    setSelected(false);
    onChangeRef.current(next, null);
    field.current?.focus();
  }, [field, value]);

  const syncRef = useRef(sync);
  syncRef.current = sync;
  const copy = useCallback((event: ClipboardEvent<T>, cut: boolean) => {
    const el = event.currentTarget;
    const { display, token } = layoutRef.current;
    const current = contactRef.current;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    if (!token || !current || start === end || end <= token.start || start >= token.end) return;
    event.preventDefault();
    const text = display.slice(start, end).replace(display.slice(token.start, token.end), `@${current.label}`);
    event.clipboardData.setData('text/plain', cleanMentionText(text));
    if (!cut) return;
    lastSelection.current = { start, end };
    el.setRangeText('', start, end, 'start');
    syncRef.current(el);
  }, []);

  const selectChip = useCallback(() => {
    const el = field.current;
    const { token } = layoutRef.current;
    if (!el || !token) return;
    el.focus();
    el.setSelectionRange(token.start, token.end);
    setSelected(true);
  }, [field]);

  const overlay =
    contact && layout.token ? (
      <div className="inline-mention__layer" style={layerStyle(field.current)}>
        <div
          ref={chipRef}
          className="inline-mention__chip"
          style={box ? { left: box.left, top: box.top, width: box.width } : { visibility: 'hidden' }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={selectChip}
        >
          {chipLabel === undefined ? (
            <ContactProfileHover
              contacts={[{ id: contact.contactId, displayName: contact.label }]}
              className="inline-mention__hover"
              interactiveChild
            >
              <ContactMentionChip
                variant="inline"
                selected={selected}
                label={`@${contact.label}`}
                fullLabel={`@${contact.label}`}
                remove={remove}
              />
            </ContactProfileHover>
          ) : (
            <ContactMentionChip
              variant="inline"
              selected={selected}
              label={chipLabel}
              fullLabel={chipLabel}
              remove={remove}
            />
          )}
        </div>
      </div>
    ) : null;

  return {
    display: layout.display,
    onChange: handleChange,
    sync,
    onSelect: handleSelect,
    onCopy: (event) => copy(event, false),
    onCut: (event) => copy(event, true),
    onKeyDown: handleKeyDown,
    overlay,
    picker,
  };
}

/** The label's own text width: the label fills the chip, so its box width says nothing about the text. */
function naturalWidth(el: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  return Math.ceil(range.getBoundingClientRect().width);
}

/** The layer covers the field's padding box, so a scrolled chip is clipped at the field's edges. */
function layerStyle(field: Field | null): CSSProperties | undefined {
  if (!field) return undefined;
  return {
    left: field.offsetLeft + field.clientLeft,
    top: field.offsetTop + field.clientTop,
    width: field.clientWidth,
    height: field.clientHeight,
  };
}

/** The viewport x of the character at `index`, where the picker's left edge goes (D6). */
function anchorFor(field: Field, text: string, index: number): number | undefined {
  const box = measureRange(field, text, { start: index, end: index + 1 });
  if (!box) return undefined;
  return field.getBoundingClientRect().left + field.clientLeft + box.left;
}
