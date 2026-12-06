/** One person's People row body: name and relationship, kind and identities, groups, last interaction. */
import { ATTENTION_LABELS, attentionSourceLabel } from '../../../../shared/web/attention';
import type { ContactSummary } from '../../../../shared/web/types.js';
import type { FavoriteOrigin } from '../../../../shared/web/contactManagement.js';
import { Avatar } from '../Avatar.js';
import { GroupPills } from './GroupPills.js';
import { Icon } from '../ui/Icon.js';
import { formatListDate } from '../../lib/listDate.js';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { dateOfAllDayKey } from '../../../../shared/web/allDayDate.js';

/** Where a favorite comes from, in the user's words; a source star is read-only in Brief. */
export function favoriteOriginLabel(origin: FavoriteOrigin): string {
  return origin.kind === 'brief' ? 'Favorite in Brief' : `Google Contacts · ${origin.accountLabel}`;
}

export function PersonRowContent({
  person,
  exceptGroup,
  pending,
  origins,
}: {
  person: ContactSummary;
  exceptGroup?: string | undefined;
  pending: boolean;
  origins?: readonly FavoriteOrigin[] | undefined;
}): JSX.Element {
  return (
    <>
      <Avatar name={person.displayName} uri={person.avatarUri} nameKnown={person.nameKnown} size="md" />
      <span className="contact-list__identity">
        <strong className="contact-list__name">
          {person.displayName}
          {person.relationship ? <span className="contact-list__relationship"> · {person.relationship}</span> : null}
        </strong>
        <span className="contact-list__metadata">
          {[
            person.status === 'unknown' ? 'Unknown contact' : person.kind === 'service' ? 'Service' : 'Person',
            person.identityCount === undefined
              ? null
              : person.identityCount.toLocaleString() + (person.identityCount === 1 ? ' identity' : ' identities'),
            person.contentCount.toLocaleString() + ' source ' + (person.contentCount === 1 ? 'item' : 'items'),
            person.nameKnown === false ? 'Name not supplied' : null,
            person.attention
              ? `${ATTENTION_LABELS[person.attention.level]} · ${attentionSourceLabel(person.attention.source)}`
              : null,
            pending ? 'Change saved, regrouping' : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {origins?.length ? (
          <span className="brief-cm-meta" data-testid="favorite-origins">
            {origins.map(favoriteOriginLabel).join(' · ')}
          </span>
        ) : null}
        {person.status === 'unknown' && person.nameSuggestions?.[0] ? (
          <span className="brief-cm-meta">
            Name suggested: {person.nameSuggestions[0].name} ·{' '}
            {CONTENT_SOURCE_LABELS[
              person.nameSuggestions[0].evidence[0]?.source as keyof typeof CONTENT_SOURCE_LABELS
            ] ?? 'Source'}
          </span>
        ) : null}
        {person.groups?.length ? <GroupPills groups={person.groups} except={exceptGroup} /> : null}
      </span>
      <span className="contact-list__activity">
        {person.lastInteractionAt === null ? (
          'No dated interaction'
        ) : (
          <>
            Last interaction{' '}
            <time
              dateTime={
                person.lastInteractionAllDay
                  ? dateOfAllDayKey(person.lastInteractionAt)
                  : new Date(person.lastInteractionAt).toISOString()
              }
            >
              {formatListDate(person.lastInteractionAt, person.lastInteractionAllDay === true, Date.now())}
            </time>
          </>
        )}
      </span>
      <Icon name="arrow_forward" size={18} className="contact-list__arrow" />
    </>
  );
}
