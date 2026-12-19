import { useNavigationVisitState, useOptionalNavigationHistory } from '../../lib/navigationHistoryContext';
import { useLocation } from 'react-router-dom';
/**
 * A Contact's reply box (add-contact-ask-and-reply D148, contact-reply spec). It writes through the chosen channel's
 * existing composer and adds no writer of its own:
 *
 *   • Channels are `contactReplyChannels` (chosen first, then most recent), with mail kept only for accounts
 *     `composeAccounts` lists, as the Inbox's New message does. No channel: the box is absent.
 *   • Slack, WhatsApp and iMessage with a held conversation mount `ConversationComposer`, keyed on the conversation, so
 *     the box and Chat edit that conversation's one draft under ChatComposer's revision and conflict rules.
 *   • A WhatsApp number or Messages address with no chat starts its draft once, on the user's first action (the number
 *     is checked then), through `whatsappStartDraft` / `imessageStartDraft`; the draft id is kept as the channel's
 *     `draftRef` and reopened afterwards. A draft that is gone is forgotten (`clearContactReplyDraft`, which leaves the
 *     channel's place in the list alone) and starts afresh on the next action.
 *   • Mail mounts `MailComposer` inline on the user's action only: "Continue your draft to …" resumes the kept
 *     `draftRef`, else "Write to …" opens a New message to the Contact's address. A page view opens neither, so it
 *     writes no draft and holds none of the account's mail checks (an open compose session holds its Gmail reads). A
 *     resumed draft that is gone or was sent drops the `draftRef` and a New message opens in its place.
 *   • A channel that needs a step says so and links to it (Slack session lost or disconnected: Reconnect in Settings;
 *     WhatsApp unlinked: Link in Settings), from the step the reply-channel read carries; its draft stays editable with no
 *     Send.
 *   • Only the chosen channel's composer is mounted, so its leave-page guard is the one the router consults. Switching
 *     with text in the box carries it (align-contact-page-with-mocks D6a): the chosen channel's draft takes the text and
 *     the channel left takes what that draft held, through the mounted composer's `TextCarry`; mail opens a new message
 *     holding the text and leaves a kept mail draft as it is. With an empty box, switching first saves a chat composer's
 *     pending text (unmounting would drop it). Either way the box stays put, saying why, when a save fails. Mail saves
 *     itself as it unmounts. Choosing a channel, and every new `draftRef`, is saved with `setContactReplyChannel`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { brief } from '../../lib/brief.js';
import { contactFirstName } from '../../lib/contactFirstName.js';
import type { ChatDraft } from '../../../../shared/web/chat';
import type { ComposeAccount, ComposeStatus, ComposeTarget } from '../../../../shared/web/emailCompose';
import type { ContactDetail, ContactReplyChannel, ContactReplyStep } from '../../../../shared/web/types';
import { ChatComposer } from '../chat/ChatComposer';
import { ConversationComposer } from '../chat/ConversationComposer';
import { MailComposer } from '../compose/MailComposer';
import { RootLink as Link } from '../NavigationLink.js';
import { ReplyChannelPicker, replyChannelKey } from './ReplyChannelPicker';
import type { TextCarry, TextCarryRef } from '../../lib/textCarry';
import './contact-reply.css';

const MAIL_SOURCES = new Set<ContactReplyChannel['source']>(['gmail', 'apple-mail', 'outlook-mail']);
const LOCAL_NOTE = 'Local draft · Send only when ready';
/** Refusals that mean the kept mail draft is gone for good: discarded, sent, or deleted with its account. */
const STALE_MAIL = new Set([
  'email-compose-draft-gone',
  'draft-gone',
  'email-compose-account-changed',
  'account-removed',
]);

/** A resumed mail draft in one of these states is no longer one to write in: sent, closed, or gone at the provider. */
const GONE_STATES = new Set<ComposeStatus['state']>(['sent', 'closed', 'draft-gone']);

export interface ReplyStep {
  text: string;
  /** The control that takes the user to the step; absent when there is no step to take. */
  link?: string;
  href?: string;
}

/** The step a channel needs before it can send, from the step its reply-channel read carries; null when it can send. */
function replyStep(channel: ContactReplyChannel): ReplyStep | null {
  return replyStepOf(channel.step);
}

/** The wording and Settings link of each reply step (contact-reply: a channel that cannot send yet). */
export function replyStepOf(step: ContactReplyStep | null | undefined): ReplyStep | null {
  if (step === 'slack-session-lost')
    return {
      text: 'Slack ended Brief’s session for this workspace.',
      link: 'Reconnect in Settings',
      href: '/settings/slack',
    };
  return null;
}

export function ContactReplyBox({
  contact,
  onDraftStarted,
}: {
  contact: ContactDetail;
  onDraftStarted?: () => void;
}): JSX.Element | null {
  const [loaded, setLoaded] = useState<{ channels: ContactReplyChannel[]; accounts: ComposeAccount[] } | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [switchError, setSwitchError] = useState(''),
    /** The mounted chat composer's save, set while one is mounted. */
    flushRef = useRef<(() => Promise<boolean>) | null>(null),
    /** The mounted composer's text, which a switch carries to the chosen channel (D6a). */
    carryRef = useRef<TextCarry | null>(null),
    /** Text carried to the channel just chosen, applied once by its composer. */
    [carried, setCarried] = useState<{ key: string; text: string } | null>(null),
    switching = useRef(false);
  const location = useLocation();
  const visitId = useOptionalNavigationHistory()?.visitId ?? location.key;
  const [visitChannel, rememberVisitChannel] = useNavigationVisitState<string>('contact-reply:' + contact.id);
  const origin = (location.state as { replyOrigin?: { source?: unknown; accountId?: unknown } } | null)?.replyOrigin;
  const originSource = origin?.source,
    originAccount = origin?.accountId;
  const firstName = contactFirstName(contact);
  useEffect(() => {
    let live = true;
    // Another Contact (a merge redirect or regroup) reloads the channels and unmounts the composer, which would drop
    // text still inside its save delay: save it first.
    void flushRef.current?.();
    setLoaded(null);
    setSelected(null);
    setSwitchError('');
    void Promise.all([
      brief().contactReplyChannels(contact.id),
      brief()
        .composeAccounts()
        .catch((): ComposeAccount[] => []),
    ]).then(
      ([channels, accounts]) => {
        if (!live) return;
        const usable = channels.filter((channel) =>
          MAIL_SOURCES.has(channel.source)
            ? accounts.some((account) => account.accountId === channel.accountId)
            : channel.source !== 'slack' || channel.conversation !== null,
        );
        setLoaded({ channels: usable, accounts });
        const matches = usable.filter(
          (channel) => !channel.step && channel.source === originSource && channel.accountId === originAccount,
        );
        const restored = usable.find((channel) => replyChannelKey(channel) === visitChannel);
        const first = restored ?? (matches.length === 1 ? matches[0] : usable[0]);
        if (first) setSelected(replyChannelKey(first));
      },
      () => {
        if (live) setLoaded({ channels: [], accounts: [] });
      },
    );
    return () => {
      live = false;
    };
    // Re-read only on entry. A state update or picker change within this visit must not remount a draft.
  }, [contact.id, visitId]);
  const needsSteps = !!loaded?.channels.some((channel) => channel.source === 'slack' || channel.source === 'whatsapp');
  useEffect(() => {
    if (!needsSteps) return;
    let live = true;
    // A session ended or a link removed elsewhere: re-read this Contact's channels in the background and take only
    // their steps, so the shown channel, its draft and the user's choice stay as they are.
    const stop = brief().onConnectorStatusChanged(() => {
      void brief('background')
        .contactReplyChannels(contact.id)
        .then((fresh) => {
          if (!live) return;
          const steps = new Map(fresh.map((channel) => [replyChannelKey(channel), channel.step]));
          setLoaded((now) =>
            now
              ? {
                  ...now,
                  channels: now.channels.map((channel) => {
                    const { step: _old, ...rest } = channel;
                    const step = steps.get(replyChannelKey(channel));
                    return step ? { ...rest, step } : rest;
                  }),
                }
              : now,
          );
        })
        .catch(() => {});
    });
    return () => {
      live = false;
      stop();
    };
  }, [needsSteps, contact.id]);
  const current = loaded?.channels.find((channel) => replyChannelKey(channel) === selected);
  if (!loaded || !current) return null;
  const remember = (channel: ContactReplyChannel, draftRef: string | null): void => {
    setLoaded((now) =>
      now
        ? {
            ...now,
            channels: now.channels.map((c) =>
              replyChannelKey(c) === replyChannelKey(channel) ? { ...c, draftRef } : c,
            ),
          }
        : now,
    );
    void brief()
      .setContactReplyChannel({
        contactId: contact.id,
        source: channel.source,
        accountId: channel.accountId,
        address: channel.address,
        draftRef,
      })
      .catch(() => {});
  };
  /** A kept draft found gone on a page view: forget it, leaving the channel's chosen time (and so its place) alone. */
  const forget = (channel: ContactReplyChannel, draftRef: string): void => {
    setLoaded((now) =>
      now
        ? {
            ...now,
            channels: now.channels.map((c) =>
              replyChannelKey(c) === replyChannelKey(channel) && c.draftRef === draftRef ? { ...c, draftRef: null } : c,
            ),
          }
        : now,
    );
    void brief()
      .clearContactReplyDraft({ contactId: contact.id, source: channel.source, accountId: channel.accountId, draftRef })
      .catch(() => {});
  };
  const choose = async (channel: ContactReplyChannel): Promise<void> => {
    const key = replyChannelKey(channel);
    if (key === selected || switching.current) return;
    switching.current = true;
    const notSaved = 'This draft is not saved yet. Save it or keep the saved version before changing channel.';
    try {
      const carry = carryRef.current;
      let text: string | null = null;
      if (carry && carry.text().trim()) {
        // The text follows the user (D6a): the channel left takes what the chosen one held, so nothing is lost.
        const displaced = await heldText(channel).catch(() => null);
        text = displaced === null ? null : await carry.exchange(displaced);
        if (text === null) {
          setSwitchError(notSaved);
          return;
        }
      } else {
        const save = flushRef.current;
        if (save && !(await save())) {
          setSwitchError(notSaved);
          return;
        }
      }
      setSwitchError('');
      setCarried(text ? { key, text } : null);
      rememberVisitChannel(key);
      setSelected(key);
      remember(channel, channel.draftRef);
    } finally {
      switching.current = false;
    }
  };
  const picker = (
    <ReplyChannelPicker
      firstName={firstName}
      channels={loaded.channels}
      selected={current}
      onChoose={(channel) => void choose(channel)}
    />
  );
  const props = {
    channel: current,
    firstName,
    displayName: contact.displayName,
    leading: picker,
    onDraftRef: (draftRef: string | null) => remember(current, draftRef),
    onDraftGone: (draftRef: string) => forget(current, draftRef),
    carryRef,
    carry: carried?.key === replyChannelKey(current) ? carried.text : undefined,
    onDraftStarted,
  };
  return (
    <section className="contact-reply" aria-label={`Reply to ${firstName}`}>
      {switchError && (
        <p className="contact-reply__step" role="alert">
          {switchError}
        </p>
      )}
      <div key={replyChannelKey(current)} className="contact-reply__channel">
        {MAIL_SOURCES.has(current.source) ? (
          <MailReply {...props} account={loaded.accounts.find((a) => a.accountId === current.accountId)} />
        ) : (
          <ChatReply {...props} step={replyStep(current)} flushRef={flushRef} />
        )}
      </div>
    </section>
  );
}

/** The mounted chat composer's save, which a channel switch runs first (ChatComposer `flushRef`). */
type ChatFlushRef = { current: (() => Promise<boolean>) | null };

/** The text the chosen channel's draft holds now, which moves to the channel left (D6a). Mail opens a new message. */
async function heldText(channel: ContactReplyChannel): Promise<string> {
  if (MAIL_SOURCES.has(channel.source)) return '';
  if (channel.conversation) return (await brief().chatDraftForConversation(channel.conversation, null))?.body ?? '';
  if (channel.draftRef) return (await brief().chatDraft(channel.draftRef))?.body ?? '';
  return '';
}

interface ChannelProps {
  channel: ContactReplyChannel;
  firstName: string;
  displayName: string;
  /** The channel picker, drawn in the composer's actions row. */
  leading: ReactNode;
  onDraftRef: (draftRef: string | null) => void;
  /** The kept draft is gone, found without the user acting. */
  onDraftGone: (draftRef: string) => void;
  /** The composer's text handle for a switch to carry, and text carried in from the channel left (D6a). */
  carryRef: TextCarryRef;
  carry: string | undefined;
  onDraftStarted?: (() => void) | undefined;
}

export function StepNotice({ step }: { step: ReplyStep }): JSX.Element {
  return (
    <p className="contact-reply__step" role="status">
      {step.text}
      {step.href && step.link ? (
        <>
          {' '}
          <Link to={step.href}>{step.link}</Link>
        </>
      ) : null}
    </p>
  );
}

/** Before a composer opens: one control that starts or resumes the draft on the user's own action, beside the picker. */
function Opener({
  firstName,
  resume = false,
  disabled,
  onOpen,
  leading,
}: {
  firstName: string;
  /** A kept draft waits: the control continues it. */
  resume?: boolean;
  disabled: boolean;
  onOpen: () => void;
  leading: ReactNode;
}): JSX.Element {
  return (
    <>
      <div className="contact-reply__frame">
        <button type="button" className="contact-reply__opener" disabled={disabled} onClick={onOpen}>
          {resume ? `Continue your draft to ${firstName}…` : `Write to ${firstName}…`}
        </button>
        <div className="contact-reply__actions">{leading}</div>
      </div>
      <p className="contact-reply__note">{LOCAL_NOTE}</p>
    </>
  );
}

function ChatReply({
  channel,
  firstName,
  displayName,
  leading,
  onDraftRef,
  onDraftGone,
  step,
  flushRef,
  carryRef,
  carry,
  onDraftStarted,
}: ChannelProps & { step: ReplyStep | null; flushRef: ChatFlushRef }): JSX.Element {
  const offerFiles = channel.source !== 'slack';
  if (channel.conversation)
    return (
      <>
        {step && <StepNotice step={step} />}
        <div className="contact-reply__frame">
          <ConversationComposer
            key={`${JSON.stringify(channel.conversation)}\nparent:`}
            conversation={channel.conversation}
            parent={null}
            replyQuote={null}
            imessageService={channel.imessageService ?? null}
            conversationLabel={{ conversation: channel.conversation, label: displayName }}
            offerSend={!step}
            offerFiles={offerFiles}
            leading={leading}
            flushRef={flushRef}
            embedded
            contactCompact
            carryRef={carryRef}
            carry={carry}
            onDraftStarted={onDraftStarted}
          />
        </div>
      </>
    );
  return (
    <ChatDraftReply
      channel={channel}
      firstName={firstName}
      displayName={displayName}
      leading={leading}
      onDraftRef={onDraftRef}
      onDraftGone={onDraftGone}
      step={step}
      offerFiles={offerFiles}
      flushRef={flushRef}
      carryRef={carryRef}
      carry={carry}
      onDraftStarted={onDraftStarted}
    />
  );
}

/** A WhatsApp number or Messages address with no held chat: its own started draft, kept as `draftRef`. */
function ChatDraftReply({
  channel,
  firstName,
  leading,
  onDraftRef,
  onDraftGone,
  step,
  offerFiles,
  flushRef,
  carryRef,
  carry,
  onDraftStarted,
}: ChannelProps & { step: ReplyStep | null; offerFiles: boolean; flushRef: ChatFlushRef }): JSX.Element {
  const [draft, setDraft] = useState<ChatDraft | null | 'opening'>(channel.draftRef ? 'opening' : null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    frame = useRef<HTMLDivElement>(null),
    focusNext = useRef(false);
  useEffect(() => {
    const ref = channel.draftRef;
    if (!ref) return;
    let live = true;
    void brief()
      .chatDraft(ref)
      .then((held) => {
        if (!live) return;
        setDraft(held);
        // The draft was sent or discarded: the next action starts a fresh one.
        if (!held) onDraftGone(ref);
      })
      .catch(() => {
        if (!live) return;
        setDraft(null);
        setError('The local draft could not be opened.');
      });
    return () => {
      live = false;
    };
    // Read once per mount: later draftRef changes come from this component's own start.
  }, []);
  useEffect(() => {
    if (!focusNext.current || !draft || draft === 'opening') return;
    focusNext.current = false;
    frame.current?.querySelector('textarea')?.focus();
  }, [draft]);
  const start = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const next =
        channel.source === 'whatsapp'
          ? await brief().whatsappStartDraft({
              mode: 'phone',
              accountId: channel.accountId,
              phone: channel.address,
              selectedIdentity: channel.address,
            })
          : await brief().imessageStartDraft({
              accountId: channel.accountId,
              address: channel.address,
              service: channel.imessageService ?? 'imessage',
            });
      onDraftRef(next.id);
      focusNext.current = true;
      setDraft(next);
    } catch {
      setError('Could not prepare this local draft. The number or account may have changed.');
    } finally {
      setBusy(false);
    }
  };
  // Text carried in is the user's action here: a number with no draft yet starts one to hold it (D6a).
  const startedForCarry = useRef(false);
  useEffect(() => {
    if (carry === undefined || draft !== null || startedForCarry.current || step) return;
    startedForCarry.current = true;
    void start();
  }, [carry, draft]);
  return (
    <>
      {step && <StepNotice step={step} />}
      {error && (
        <p className="contact-reply__step" role="alert">
          {error}
        </p>
      )}
      {draft === 'opening' ? (
        <div className="contact-reply__frame">
          <p role="status">Opening local draft…</p>
          <div className="contact-reply__actions">{leading}</div>
        </div>
      ) : draft ? (
        <div className="contact-reply__frame" ref={frame}>
          <ChatComposer
            key={draft.id}
            initial={draft}
            target={draft}
            imessageService={channel.imessageService ?? null}
            offerSend={!step}
            offerFiles={offerFiles}
            leading={leading}
            onDraftReplaced={(next) => onDraftRef(next.id)}
            flushRef={flushRef}
            embedded
            contactCompact
            carryRef={carryRef}
            carry={carry}
            onDraftStarted={onDraftStarted}
          />
        </div>
      ) : step ? (
        <div className="contact-reply__frame">
          <div className="contact-reply__actions">{leading}</div>
        </div>
      ) : (
        <Opener firstName={firstName} disabled={busy} onOpen={() => void start()} leading={leading} />
      )}
    </>
  );
}

/**
 * Gmail, Apple Mail or Outlook: a New message to the Contact's address, or the kept draft resumed, each on the user's
 * click.
 */
function MailReply({
  channel,
  firstName,
  leading,
  onDraftRef,
  account,
  carryRef,
  carry,
  onDraftStarted,
}: ChannelProps & { account: ComposeAccount | undefined }): JSX.Element {
  const fresh = (): ComposeTarget => ({ kind: 'new', accountId: channel.accountId, to: [channel.address] });
  // Text carried in opens a new message holding it; a kept draft stays as it is, in Inbox › Drafts (D6a).
  const [opening, setOpening] = useState<{ target: ComposeTarget; epoch: number } | null>(
    carry !== undefined ? { target: fresh(), epoch: 1 } : null,
  );
  const kept = useRef(channel.draftRef);
  /** The resumed draft is gone or was sent: forget it and open a New message in its place. */
  const drop = (): void => {
    kept.current = null;
    onDraftRef(null);
    setOpening((now) => ({ target: fresh(), epoch: (now?.epoch ?? 0) + 1 }));
  };
  if (!opening)
    return (
      <Opener
        firstName={firstName}
        resume={!!kept.current}
        disabled={false}
        leading={leading}
        onOpen={() =>
          setOpening((now) => ({
            target: kept.current ? { kind: 'resume', composeId: kept.current } : fresh(),
            epoch: (now?.epoch ?? 0) + 1,
          }))
        }
      />
    );
  return (
    <>
      <div className="contact-reply__frame">
        <MailComposer
          key={`${opening.epoch}:${JSON.stringify(opening.target)}`}
          target={opening.target}
          placement="inline"
          account={account}
          autoFocus
          leading={leading}
          carryRef={carryRef}
          initialBody={opening.epoch === 1 && carry !== undefined ? carry : undefined}
          onDraftStarted={onDraftStarted}
          onSession={(composeId: string, accountId: string, state: ComposeStatus['state']) => {
            if (opening.target.kind === 'resume' && GONE_STATES.has(state)) {
              drop();
              return;
            }
            // A From changed to another account in the composer belongs to that account's channel, not this one.
            if (accountId !== channel.accountId || composeId === kept.current) return;
            kept.current = composeId;
            onDraftRef(composeId);
          }}
          onOpenFailed={(code) => {
            if (opening.target.kind === 'resume' && STALE_MAIL.has(code)) drop();
          }}
          onClosed={() => setOpening(null)}
        />
      </div>
      <p className="contact-reply__note">{LOCAL_NOTE}</p>
    </>
  );
}
