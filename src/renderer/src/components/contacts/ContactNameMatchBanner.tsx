import { RootLink } from '../NavigationLink.js';
import { Button } from '../ui/button.js';

export function ContactNameMatchBanner({
  contactId,
  otherCount,
}: {
  contactId: string;
  otherCount: number;
}): JSX.Element {
  const href = `/contacts?${new URLSearchParams({ view: 'review', item: `name-match:${contactId}` })}`;
  return (
    <div className="brief-contact__name-match" data-testid="contact-name-match-banner">
      <strong>
        {otherCount} other {otherCount === 1 ? 'contact has' : 'contacts have'} similar names
      </strong>
      <Button asChild variant="secondary" size="compact">
        <RootLink to={href} data-testid="contact-review-matches">
          Review matches
        </RootLink>
      </Button>
    </div>
  );
}
