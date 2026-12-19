/**
 * People's header and its three tabs (restructure-people-three-tabs): Review, Attention rules and All contacts.
 * The header is the same on each tab: the people and services totals, Identities and New contact.
 */
import { useCallback, useEffect, useState } from 'react';
import type { PeopleReviewCounts } from '../../../../shared/web/peopleReview';
import { brief } from '../../lib/brief.js';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged.js';
import type { PeopleTab } from '../../pages/peopleLocation.js';
import { DrilldownLink } from '../NavigationLink.js';
import { Button } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';
import { ScopeTabs } from '../ui/scope-tabs.js';

/** "3,511 people and 714 services", then the decisions that wait on the Review tab. */
export function peopleSubtitle(
  totals: { people: number; services: number } | null,
  review: PeopleReviewCounts | null,
  tab: PeopleTab,
): string {
  const parts: string[] = [];
  if (totals)
    parts.push(
      `${totals.people.toLocaleString()} ${totals.people === 1 ? 'person' : 'people'} and ${totals.services.toLocaleString()} ${totals.services === 1 ? 'service' : 'services'}`,
    );
  if (tab === 'review' && review?.total)
    parts.push(`${review.total.toLocaleString()} ${review.total === 1 ? 'decision waits' : 'decisions wait'} for you`);
  return parts.join(' · ');
}

function useKnownTotals(enabled: boolean): { people: number; services: number } | null {
  const [totals, setTotals] = useState<{ people: number; services: number } | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let live = true;
    // The People list supplies its own totals; a test double of brief() without the request reads as no totals.
    if (!enabled || typeof brief().listContactsPage !== 'function') return;
    void brief(generation ? 'background' : 'foreground')
      .listContactsPage({ limit: 1, filter: 'all', status: 'known', counts: true })
      .then(
        (page) => {
          if (live && page.counts) setTotals({ people: page.counts.people, services: page.counts.services });
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [generation, enabled]);
  useSourceDataChanged(useCallback(() => setGeneration((n) => n + 1), []));
  return totals;
}

export function PeopleTabs({
  tab,
  review,
  listTotals,
  onSelect,
  onNewContact,
}: {
  tab: PeopleTab;
  review: PeopleReviewCounts | null;
  /** The People list's own totals while it shows; undefined on the other views, which read them here. */
  listTotals?: { people: number; services: number } | null | undefined;
  onSelect(tab: PeopleTab): void;
  onNewContact(): void;
}): JSX.Element {
  const read = useKnownTotals(listTotals === undefined);
  const totals = listTotals === undefined ? read : listTotals;
  return (
    <>
      <header className="brief-people__header">
        <div>
          <h1 className="page__title">People</h1>
          <p className="brief-people__subhead" data-testid="people-dek">
            {peopleSubtitle(totals, review, tab)}
          </p>
        </div>
        <div className="brief-people__actions">
          <Button asChild variant="ghost">
            <DrilldownLink to="/contacts/identities" data-testid="people-identities">
              <Icon name="fingerprint" size={16} />
              Identities
            </DrilldownLink>
          </Button>
          <Button onClick={onNewContact} data-testid="people-new-contact">
            <Icon name="add" size={16} />
            New contact
          </Button>
        </div>
      </header>
      <ScopeTabs<PeopleTab>
        label="People sections"
        testId="people-tabs"
        selected={tab}
        onSelect={onSelect}
        tabs={[
          { id: 'all', label: 'All contacts' },
          {
            id: 'review',
            label: 'Review',
            ...(review?.total ? { count: review.total.toLocaleString(), countTestId: 'people-review-count' } : {}),
          },
          { id: 'attention', label: 'Attention rules' },
        ]}
      />
    </>
  );
}
