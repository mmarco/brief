import { useContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ContactDetail } from '../../../shared/web/types';
import type { SourceKind } from '../../../shared/web/sourceDescriptors';
import { brief } from '../lib/brief';
import { Avatar } from './Avatar';
import { SourceLogo } from './ui/SourceLogo';
import { ContactOrigin, DrilldownLink } from './NavigationLink';
import { Popover, PopoverAnchor, PopoverContent } from './ui/popover';

let dismissActive: (() => void) | null = null;

export type ProfileContact = { id: string; displayName: string };

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The first control in tab order after `anchor` and outside it and `skip`, or null. */
function nextTabbableAfter(anchor: Element, skip: Element): HTMLElement | null {
  for (const candidate of anchor.ownerDocument.querySelectorAll<HTMLElement>(TABBABLE)) {
    if (anchor.contains(candidate) || skip.contains(candidate) || candidate.tabIndex < 0) continue;
    if (candidate.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    if (anchor.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) return candidate;
  }
  return null;
}
type ProfileProps = { contacts: readonly ProfileContact[]; identity?: string | undefined };
type ProfileDetail = ContactDetail | null | undefined;
type PersonProps = { sourceLine?: ReactNode; contact: ProfileContact; identity?: string | undefined };

/**
 * A recorded identity that no Contact holds. `identifier` is the identity as the source shows it; `searchValue`, when
 * given, is the form People search matches (a normalized number), else the identifier is searched.
 */
export type UnresolvedIdentity = {
  identifier: string;
  searchValue?: string | undefined;
  suggestedName?: string | null | undefined;
  source: SourceKind;
  conversationLabel?: string | null | undefined;
};

type HoverProps = ProfileProps & {
  children: ReactNode;
  className?: string | undefined;
  label?: string | undefined;
  interactiveChild?: boolean;
  /** Shown as the no-Contact card when `contacts` is empty. Without it, an empty `contacts` renders the bare children. */
  unresolved?: UnresolvedIdentity | undefined;
};

function ReadProfile({ contact, identity, sourceLine }: PersonProps): JSX.Element {
  const [detail, setDetail] = useState<ContactDetail | null | undefined>();
  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => brief().getContact(contact.id))
      .then(
        (result) => {
          if (active) setDetail(result);
        },
        () => {
          if (active) setDetail(null);
        },
      );
    return () => {
      active = false;
    };
  }, [contact.id]);
  return <ProfileSummary contact={contact} identity={identity} sourceLine={sourceLine} detail={detail} />;
}

export function ProfileAction({ id, name }: { id: string; name: string }): JSX.Element {
  return (
    <DrilldownLink
      className="contact-profile-card__view"
      to={`/contact/${encodeURIComponent(id)}`}
      aria-label={`View profile for ${name}`}
    >
      View profile <span aria-hidden="true">{'\u2192'}</span>
    </DrilldownLink>
  );
}

function ProfileSummary({
  contact,
  identity,
  detail,
  sourceLine,
}: PersonProps & { detail: ProfileDetail }): JSX.Element {
  const name = detail?.displayName || contact.displayName;
  const address = identity || detail?.identifiers?.find((entry) => entry.kind !== 'card')?.value;
  return (
    <div className="contact-profile-card__person">
      <Avatar size="md" name={name} uri={detail?.avatarUri ?? null} nameKnown={detail?.nameKnown} />
      <div className="contact-profile-card__details">
        <strong>{name}</strong>
        {detail && (detail.jobTitle || detail.organization) ? (
          <span>{[detail.jobTitle, detail.organization].filter(Boolean).join(' · ')}</span>
        ) : null}
        {address && address !== name ? <span>{address}</span> : null}
        {sourceLine}
        {detail ? (
          <ProfileAction id={detail.id} name={name} />
        ) : (
          <span role="status">{detail === null ? 'Contact unavailable' : 'Loading profile…'}</span>
        )}
      </div>
    </div>
  );
}

/** The card for an identity no Contact holds. Find in People only searches: it writes no Contact state. */
export function NoContactProfile({ unresolved }: { unresolved: UnresolvedIdentity }): JSX.Element {
  const { identifier, searchValue, suggestedName, source, conversationLabel } = unresolved;
  const query = searchValue || identifier;
  // A suggestion that only repeats the identity, in either form, adds nothing.
  const suggestion =
    suggestedName && suggestedName !== identifier && suggestedName !== searchValue ? suggestedName : null;
  return (
    <div className="contact-profile-card__person">
      <Avatar size="md" name={identifier} uri={null} nameKnown={false} />
      <div className="contact-profile-card__details">
        <strong>{identifier}</strong>
        {suggestion ? <span>{`~ ${suggestion}`}</span> : null}
        <span className="contact-profile-card__origin">
          <SourceLogo source={source} size={14} showLabel />
          {conversationLabel ? (
            <span>
              {' · '}
              {conversationLabel}
            </span>
          ) : null}
        </span>
        <DrilldownLink
          className="contact-profile-card__view contact-profile-card__view--find"
          to={`/contacts?query=${encodeURIComponent(query)}&status=all`}
          aria-label={`Find ${identifier} in People`}
        >
          Find in People <span aria-hidden="true">{'\u2192'}</span>
        </DrilldownLink>
      </div>
    </div>
  );
}

/** Used directly inside the existing Inbox sender popover as well as the compact participant card. */
export function ContactProfileLinks({
  contacts,
  identity,
  loadedProfile,
  sourceLine,
}: ProfileProps & {
  sourceLine?: ReactNode;
  loadedProfile?: { detail: ProfileDetail } | undefined;
}): JSX.Element | null {
  const origin = useContext(ContactOrigin);
  const source =
    sourceLine ??
    (origin && (
      <span className="contact-profile-card__origin">
        <SourceLogo source={origin.source} size={14} showLabel />
        {origin.accountLabel && (
          <span>
            {'· '}
            {origin.accountLabel}
          </span>
        )}
      </span>
    ));
  const first = contacts[0];
  if (!first) return null;
  if (contacts.length === 1) {
    if (loadedProfile)
      return <ProfileSummary sourceLine={source} contact={first} identity={identity} detail={loadedProfile.detail} />;
    return <ReadProfile sourceLine={source} key={first.id} contact={first} identity={identity} />;
  }
  return (
    <div className="contact-profile-card__details">
      <strong>{identity || 'Shared identity'}</strong>
      {source}
      {contacts.map((contact) => (
        <div key={contact.id} className="contact-profile-card__holder">
          <span>{contact.displayName}</span>
          <ProfileAction id={contact.id} name={contact.displayName} />
        </div>
      ))}
    </div>
  );
}

export function ContactProfileHover(props: HoverProps): JSX.Element {
  if (!props.contacts.length) {
    if (!props.unresolved) return <>{props.children}</>;
    return <ProfileTrigger key={`unresolved:${props.unresolved.identifier}`} {...props} />;
  }
  return <ProfileTrigger key={JSON.stringify(props.contacts.map(({ id }) => id))} {...props} />;
}

function ProfileTrigger({
  contacts,
  identity,
  unresolved,
  children,
  className,
  label,
  interactiveChild,
}: HoverProps): JSX.Element {
  const noContact = contacts.length ? undefined : unresolved;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoring = useRef(false);
  const touch = useRef(false);
  const clear = () => clearTimeout(timer.current);
  const dismiss = useCallback(() => {
    clearTimeout(timer.current);
    if (dismissActive === dismiss) dismissActive = null;
    setOpen(false);
  }, []);
  const show = () => {
    clear();
    if (dismissActive !== dismiss) dismissActive?.();
    dismissActive = dismiss;
    setOpen(true);
  };
  const leave = () => {
    clear();
    timer.current = setTimeout(() => {
      if (!panel.current?.contains(document.activeElement) && !anchor.current?.contains(document.activeElement))
        dismiss();
    }, 180);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (dismissActive === dismiss) dismissActive = null;
    },
    [dismiss],
  );
  return (
    <>
      <span
        ref={anchor}
        className={className}
        aria-label={label}
        data-contact-profile-trigger={contacts[0]?.id ?? ''}
        role={interactiveChild ? undefined : 'button'}
        tabIndex={interactiveChild ? undefined : 0}
        aria-haspopup={interactiveChild ? undefined : 'dialog'}
        aria-expanded={interactiveChild ? undefined : open}
        onPointerEnter={(event) => {
          clear();
          if (event.pointerType !== 'touch') timer.current = setTimeout(show, 180);
        }}
        onPointerDown={(event) => {
          touch.current = event.pointerType === 'touch';
        }}
        onClickCapture={(event) => {
          const tapped = touch.current;
          touch.current = false;
          if (!tapped || !interactiveChild || !(event.target instanceof Element) || event.target.closest('button'))
            return;
          // A tap on a name previews it. Keep an embedded remove button's ordinary action.
          event.preventDefault();
          event.stopPropagation();
          show();
        }}
        onPointerLeave={leave}
        onFocus={(event) => {
          returnFocus.current = event.target;
          if (!restoring.current) show();
        }}
        onBlur={(event) => {
          if (!panel.current?.contains(event.relatedTarget) && !anchor.current?.contains(event.relatedTarget))
            dismiss();
        }}
        onClick={(event) => {
          if (!interactiveChild) {
            event.stopPropagation();
            show();
          }
        }}
        onKeyDown={(event) => {
          if (open && event.key === 'Tab' && !event.shiftKey) {
            const link = panel.current?.querySelector('a');
            if (link) {
              event.preventDefault();
              link.focus();
            }
          } else if (!interactiveChild && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            event.stopPropagation();
            show();
          }
        }}
      >
        {children}
      </span>
      {open ? (
        <Popover
          open
          onOpenChange={(next) => {
            if (!next) dismiss();
          }}
        >
          <PopoverAnchor
            virtualRef={
              className === 'contact-profile-inline' && anchor.current?.firstElementChild
                ? { current: anchor.current.firstElementChild }
                : anchor
            }
          />
          <PopoverContent
            ref={panel}
            className="contact-profile-card"
            align="start"
            sideOffset={4}
            aria-label={
              noContact
                ? `Profile for ${noContact.identifier}`
                : contacts.length === 1
                  ? 'Contact profile'
                  : 'Contact profiles'
            }
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (anchor.current?.contains(event.target as Node)) event.preventDefault();
            }}
            onEscapeKeyDown={() => {
              if (panel.current?.contains(document.activeElement)) {
                restoring.current = true;
                (
                  returnFocus.current ??
                  anchor.current?.querySelector<HTMLElement>('a,button') ??
                  anchor.current
                )?.focus();
                restoring.current = false;
              }
              dismiss();
            }}
            // A press in the portal is inside its host interaction, including the Search dropdown.
            onPointerDown={(event) => event.stopPropagation()}
            onPointerEnter={clear}
            onPointerLeave={leave}
            onFocusCapture={clear}
            onClick={(event) => {
              event.stopPropagation();
              if (event.target instanceof Element && event.target.closest('a')) dismiss();
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Tab' || !panel.current) return;
              const links = panel.current.querySelectorAll<HTMLElement>(TABBABLE);
              if (event.shiftKey && event.target === links[0]) {
                event.preventDefault();
                (returnFocus.current ?? anchor.current)?.focus();
              } else if (!event.shiftKey && event.target === links[links.length - 1]) {
                // The popover's focus scope loops, so forward Tab from the last link would stay in the card. Go on to
                // the control after the name, as if the card were not there, and close the card.
                event.preventDefault();
                const next = anchor.current && nextTabbableAfter(anchor.current, panel.current);
                restoring.current = true;
                (next ?? returnFocus.current ?? anchor.current)?.focus();
                restoring.current = false;
                dismiss();
              }
            }}
          >
            {noContact ? (
              <NoContactProfile unresolved={noContact} />
            ) : (
              <ContactProfileLinks contacts={contacts} identity={identity} />
            )}
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
}
