import { PartyName } from '../content-detail/DetailParts';
import type { DirectPartner } from '../content-detail/unresolvedParty';
import type { DmHeadingParticipant } from '../../../../shared/web/chat';

/**
 * Show separate profile targets only for participants identified by the source. A direct conversation's `partner`
 * (messaging-polish D1), read from its newest held message, adds the shared-identity or no-Contact card to the one
 * participant that no Contact holds, or previews the whole title when the source names no participant.
 */
export function DmHeading({
  title,
  participants,
  tail,
  partner,
}: {
  title: string;
  participants?: readonly DmHeadingParticipant[] | undefined;
  tail?: string | undefined;
  partner?: DirectPartner | null | undefined;
}): JSX.Element {
  if (!participants?.length)
    return partner ? (
      <PartyName text={title} contact={partner.contact} shared={partner.shared} unresolved={partner.unresolved} />
    ) : (
      <>{title}</>
    );
  // Only the one other person of a direct conversation can take the partner's card; a Contact link always wins.
  const direct = participants.length === 1 && !tail ? partner : null;
  return (
    <span>
      {participants.map((participant, index) => (
        <span key={`${participant.identity}:${index}`}>
          {index > 0 ? <span>, </span> : null}
          <PartyName
            text={participant.text}
            contact={participant.contact}
            preserveText
            {...(direct && !participant.contact ? { shared: direct.shared, unresolved: direct.unresolved } : {})}
          />
        </span>
      ))}
      {tail ? <span>{tail}</span> : null}
    </span>
  );
}
