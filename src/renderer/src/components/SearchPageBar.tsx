/** The shared top-bar field while Search owns the results route. */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useNavigationNavigate } from '../lib/navigationHistoryContext.js';
import { useSearchPageInput } from '../lib/useSearchPageInput.js';
import { searchAskOf, searchHref, askInSidebar } from '../lib/searchAskLink.js';
import { searchQueryOf } from '../lib/searchTyping.js';
import type { DraftContact } from '../lib/contactMention.js';
import { useContactScopeLabel } from './ContactMentionPicker.js';
import { useInlineMention } from './InlineMention.js';
import { isSearchShortcut } from '../lib/navigationShortcuts.js';
import { rendererPlatform } from '../lib/platform.js';
import { platformShortcutLabel } from '../../../shared/web/platformPresentation.js';
import { openAssistantSearch } from '../lib/assistantDraft.js';
import { ASK_SETTINGS_HREF, askErrorText, isAskRefusalText } from '../lib/askRefusals.js';
import { Icon } from './ui/Icon.js';
import { IconButton } from './ui/button.js';
import { useSearchPickerState } from '../lib/searchPickerContext.js';

export function SearchPageBar({ inputRef }: { inputRef: RefObject<HTMLInputElement> }): JSX.Element {
  const location = useLocation();
  const link = searchAskOf(location.search);
  const input = useSearchPageInput();
  const askingRef = useRef(false);
  const [askError, setAskError] = useState<string | null>(null);
  const navigateUpdate = useNavigationNavigate('update');
  const { setOpen: setPickerOpen } = useSearchPickerState();
  const contactLabel = useContactScopeLabel(link.contactId);
  // The chip's place in the field text: the address's `contactAt` until an edit moves it, then
  // the edit's place while that text is shown (the address catches up after the debounce).
  const [edited, setEdited] = useState<{ value: string; offset: number; contactId: string } | null>(null);
  const [picked, setPicked] = useState<{ contactId: string; label: string } | null>(null);
  const query = searchQueryOf(input.value);
  const addressOffset = Math.min(link.contactAt ?? query.length, query.length) + (input.value.length - query.length);
  const shown: DraftContact | null = link.contactId
    ? {
        contactId: link.contactId,
        label: contactLabel ?? (picked?.contactId === link.contactId ? picked.label : 'Contact'),
        offset:
          edited && edited.value === input.value && edited.contactId === link.contactId ? edited.offset : addressOffset,
      }
    : null;
  const mention = useInlineMention({
    field: inputRef,
    value: input.value,
    contact: shown,
    isComposing: input.isComposing,
    // Until the Contact's name loads, or when it cannot, the chip says so without an @ name.
    chipLabel:
      contactLabel === null
        ? 'Contact unavailable'
        : contactLabel === undefined && picked?.contactId !== link.contactId
          ? 'Contact'
          : undefined,
    onChange: (value, contact) => {
      setAskError(null);
      input.setValue(value);
      if (!contact) {
        setEdited(null);
        input.setContactOffset(null);
        if (link.contactId) navigateUpdate(searchHref(searchQueryOf(value), null, link.group));
        return;
      }
      setEdited({ value, offset: contact.offset, contactId: contact.contactId });
      if (contact.contactId === link.contactId) {
        input.setContactOffset(contact.offset);
        return;
      }
      setPicked({ contactId: contact.contactId, label: contact.label });
      const pickedQuery = searchQueryOf(value);
      const at = Math.max(0, contact.offset - (value.length - pickedQuery.length));
      navigateUpdate(searchHref(pickedQuery, null, link.group, contact.contactId, at), { replace: true });
    },
  });
  const picker = mention.picker;

  useEffect(() => setPickerOpen(picker.open), [picker.open, setPickerOpen]);
  useEffect(() => () => setPickerOpen(false), [setPickerOpen]);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (!isSearchShortcut(event, rendererPlatform())) return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const ask = useCallback(() => {
    if (askingRef.current) return;
    if (link.contactId && !contactLabel) {
      setAskError(contactLabel === null ? 'The selected Contact is unavailable.' : 'The selected Contact is loading.');
      return;
    }
    const contact = shown && contactLabel ? { ...shown, label: contactLabel } : undefined;
    askingRef.current = true;
    setAskError(null);
    askInSidebar(input.value, contact)
      .then(openAssistantSearch)
      .catch((cause: unknown) => setAskError(askErrorText(cause)))
      .finally(() => {
        askingRef.current = false;
      });
  }, [input.value, link.contactId, contactLabel, shown]);

  return (
    <div role="search" className="search-bar search-bar--page">
      <label className="search-bar__control">
        <Icon name="search" />
        <input
          ref={inputRef}
          type="text"
          className="search-bar__input"
          aria-label="Search"
          placeholder="Search or ask anything..."
          value={mention.display}
          onChange={mention.onChange}
          onSelect={mention.onSelect}
          onCopy={mention.onCopy}
          onCut={mention.onCut}
          onCompositionStart={() => {
            input.onCompositionStart();
            picker.close();
          }}
          onCompositionEnd={(event) => {
            input.onCompositionEnd();
            mention.sync(event.currentTarget);
          }}
          onBlur={picker.close}
          role="combobox"
          aria-expanded={picker.open}
          aria-controls={picker.open ? picker.listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={picker.activeId}
          onKeyDown={(event) => {
            if (input.isComposing() || event.nativeEvent.isComposing) return;
            if (mention.onKeyDown(event)) return;
            if (picker.onKeyDown(event)) return;
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              ask();
            }
          }}
        />
        {input.value ? (
          <IconButton
            type="button"
            variant="ghost"
            size="default"
            className="search-page__clear"
            label="Clear search"
            onClick={() => {
              setEdited(null);
              input.setContactOffset(null);
              input.setValue('');
              inputRef.current?.focus();
            }}
          >
            <Icon name="close" size={18} />
          </IconButton>
        ) : (
          <span className="search-bar__ghost" aria-hidden="true">
            <kbd className="search-bar__shortcut">{platformShortcutLabel(rendererPlatform(), 'search')}</kbd>
          </span>
        )}
        {mention.overlay}
      </label>
      {picker.panel}
      {askError ? (
        <span role="alert" className="search-bar__error" data-testid="search-bar-ask-error">
          {askError}
          {isAskRefusalText(askError) ? (
            <>
              {' '}
              <Link to={ASK_SETTINGS_HREF}>Settings</Link>
            </>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
