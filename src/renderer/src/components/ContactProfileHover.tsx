import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ContactDetail } from '../../../shared/web/types';
import { brief } from '../lib/brief';
import { Avatar } from './Avatar';
import { DrilldownLink } from './NavigationLink';
import { Popover, PopoverAnchor, PopoverContent } from './ui/popover';

let dismissActive: (() => void) | null = null;

export type ProfileContact = { id: string; displayName: string };
type ProfileProps = { contacts: readonly ProfileContact[]; identity?: string | undefined };
type ProfileDetail = ContactDetail | null | undefined;
type PersonProps = { contact: ProfileContact; identity?: string | undefined };
type HoverProps = ProfileProps & {
  children: ReactNode;
  className?: string | undefined;
  label?: string | undefined;
  interactiveChild?: boolean;
};

function ReadProfile({ contact, identity }: PersonProps): JSX.Element {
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
  return <ProfileSummary contact={contact} identity={identity} detail={detail} />;
}

function ProfileSummary({ contact, identity, detail }: PersonProps & { detail: ProfileDetail }): JSX.Element {
  const name = detail?.displayName || contact.displayName;
  const address = identity || detail?.identifiers?.find((entry) => entry.kind !== 'card')?.value;
  const contents = (
    <>
      <Avatar size="md" name={name} uri={detail?.avatarUri ?? null} nameKnown={detail?.nameKnown} />
      <span className="contact-profile-card__details">
        <strong>{name}</strong>
        {detail && (detail.jobTitle || detail.organization) ? (
          <span>{[detail.jobTitle, detail.organization].filter(Boolean).join(' · ')}</span>
        ) : null}
        {address && address !== name ? <span>{address}</span> : null}
        {!detail ? <span role="status">{detail === null ? 'Contact unavailable' : 'Loading profile…'}</span> : null}
      </span>
    </>
  );
  if (!detail) return <div className="contact-profile-card__person">{contents}</div>;
  return (
    <DrilldownLink
      className="contact-profile-card__person"
      to={`/contact/${encodeURIComponent(detail.id)}`}
      aria-label={name}
    >
      {contents}
    </DrilldownLink>
  );
}

/** Used directly inside the existing Inbox sender popover as well as the compact participant card. */
export function ContactProfileLinks({
  contacts,
  identity,
  loadedProfile,
}: ProfileProps & { loadedProfile?: { detail: ProfileDetail } | undefined }): JSX.Element | null {
  const first = contacts[0];
  if (!first) return null;
  if (contacts.length === 1) {
    if (loadedProfile) return <ProfileSummary contact={first} identity={identity} detail={loadedProfile.detail} />;
    return <ReadProfile key={first.id} contact={first} identity={identity} />;
  }
  return (
    <div className="contact-profile-card__details">
      <strong>{identity || 'Shared identity'}</strong>
      {contacts.map((contact) => (
        <DrilldownLink key={contact.id} to={`/contact/${encodeURIComponent(contact.id)}`}>
          {contact.displayName}
        </DrilldownLink>
      ))}
    </div>
  );
}

export function ContactProfileHover(props: HoverProps): JSX.Element {
  if (!props.contacts.length) return <>{props.children}</>;
  return <ProfileTrigger key={JSON.stringify(props.contacts.map(({ id }) => id))} {...props} />;
}

function ProfileTrigger({ contacts, identity, children, className, label, interactiveChild }: HoverProps): JSX.Element {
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
        data-contact-profile-trigger={contacts[0]?.id}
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
          <PopoverAnchor virtualRef={anchor} />
          <PopoverContent
            ref={panel}
            className="contact-profile-card"
            align="start"
            sideOffset={4}
            aria-label={contacts.length === 1 ? 'Contact profile' : 'Contact profiles'}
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
              if (event.shiftKey && event.key === 'Tab' && event.target === panel.current?.querySelector('a')) {
                event.preventDefault();
                (returnFocus.current ?? anchor.current)?.focus();
              }
            }}
          >
            <ContactProfileLinks contacts={contacts} identity={identity} />
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
}
