import { PartyName } from '../content-detail/DetailParts';
import { ContactOrigin } from '../NavigationLink';
import type { ReaderHeading } from './conversationReaderPort';
import { MailEnvelope } from '../content-detail/MailDetail';
import { unresolvedIdentity } from '../content-detail/unresolvedParty';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { formatRecordDate } from '../../lib/listDate';

/**
 * The sender and the recipients of the selected message. Its date is on the frame's first line
 * (unify-inbox-reader-headers D2); the exact date stays in the details.
 */
export function ReaderMailEnvelope({
  mail,
  timestamp,
}: {
  mail: NonNullable<ReaderHeading['mail']>;
  timestamp: number | null;
}): JSX.Element {
  const sender = mail.participants.find((person) => person.role === 'sender');
  return (
    <ContactOrigin.Provider value={mail.origin ? { ...mail.origin, accountLabel: mail.accountAddress } : null}>
      <div className="reader-mail-envelope" data-testid="reader-mail-envelope">
        <strong>
          <PartyName
            contact={sender?.contact}
            shared={sender?.shared}
            text={sender?.name || sender?.address || 'Sender not recorded'}
            unresolved={mail.origin ? unresolvedIdentity(mail.origin.source, sender?.address, sender?.name) : undefined}
          />
        </strong>
        <RecipientSummary mail={mail} />
        <Popover>
          <PopoverTrigger asChild>
            <IconButton variant="ghost" size="compact" label="Message details" title="Message details">
              <Icon name="expand_more" size={18} />
            </IconButton>
          </PopoverTrigger>
          <PopoverContent
            className="reader-mail-envelope__details"
            data-testid="reader-mail-details"
            aria-label="Message details"
          >
            <MailEnvelope participants={mail.participants} actions={null} source={mail.origin?.source} />
            <time dateTime={timestamp === null ? undefined : new Date(timestamp).toISOString()}>
              {timestamp === null ? 'Date not recorded' : formatRecordDate(timestamp, false)}
            </time>
          </PopoverContent>
        </Popover>
      </div>
    </ContactOrigin.Provider>
  );
}

function RecipientSummary({ mail }: { mail: NonNullable<ReaderHeading['mail']> }) {
  const recipients = mail.participants.filter((person) => person.role !== 'sender');
  const first = recipients.find((person) => person.role === 'to') ?? recipients[0];
  const recipient =
    first && mail.accountAddress && first.address.toLowerCase() === mail.accountAddress.toLowerCase()
      ? 'me'
      : first?.name || first?.address || 'Recipients not recorded';

  return (
    <span className="reader-mail-envelope__summary">
      {first ? (
        <>
          {first.role === 'cc' ? 'Cc' : first.role === 'bcc' ? 'Bcc' : 'to'}{' '}
          {recipient === 'me' ? (
            recipient
          ) : (
            <PartyName
              contact={first.contact}
              shared={first.shared}
              text={recipient}
              unresolved={mail.origin ? unresolvedIdentity(mail.origin.source, first.address, first.name) : undefined}
            />
          )}
        </>
      ) : (
        'Recipients not recorded'
      )}
      {recipients.length > 1 ? ` +${recipients.length - 1}` : ''}
    </span>
  );
}
