import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { brief } from '../lib/brief.js';
import { isBrandId } from '../../../shared/web/sourceBrands.js';
import type { AccountContentResult } from '../../../shared/web/sourceInspection.js';
import { useNavigationNavigate } from '../lib/navigationHistoryContext.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { ContentBrowserPage } from './ContentBrowserPage.js';
import { AppleSourceCardsPage } from './AppleSourceCardsPage.js';
import { GoogleSourceCardsPage } from './GoogleSourceCardsPage.js';
import '../styles/content-tabs.css';

type ContentTab = 'records' | 'apple-cards' | 'google-cards';

function contentTab(value: string | null): ContentTab {
  return value === 'apple-cards' || value === 'google-cards' ? value : 'records';
}

/** The URL owns the active data owner. Only one source reader mounts at once. */
export function ContentPage(): JSX.Element {
  const [params] = useSearchParams();
  const navigate = useNavigationNavigate('update');
  const tab = contentTab(params.get('tab'));
  const scoped = params.has('scopeBrand') || params.has('scopeAccount');
  const scopeIdentity = `${params.get('scopeBrand') ?? ''}\u0000${params.get('scopeAccount') ?? ''}`;
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (params.has('scopeBrand') || params.has('scopeAccount')) {
          const next = new URLSearchParams(params);
          next.delete('record');
          if (value === 'records') next.delete('tab');
          else next.set('tab', value);
          navigate(`/content?${next.toString()}`);
        } else {
          navigate(value === 'records' ? '/content' : `/content?tab=${value}`);
        }
      }}
      className={scoped ? 'content-tabs content-tabs--scoped' : 'content-tabs content-tabs--general'}
    >
      {/* The page header, then its sub-navigation below it, never over it (docs/DESIGN.md "Page header"). */}
      <header className="content-tabs__header">
        <h1 className="page__title">Content</h1>
        <p className="content-tabs__dek">What Brief has imported from each source, one account at a time.</p>
      </header>
      <TabsList variant="scope" aria-label="Content sections" className="content-tabs__list">
        <TabsTrigger value="records">Records</TabsTrigger>
        <TabsTrigger value="apple-cards">Apple cards</TabsTrigger>
        <TabsTrigger value="google-cards">Google cards</TabsTrigger>
      </TabsList>
      <TabsContent value={tab} className="content-tabs__body">
        {tab === 'records' ? (
          <ContentBrowserPage />
        ) : tab === 'apple-cards' ? (
          params.has('scopeBrand') || params.has('scopeAccount') ? (
            <ScopedCards key={scopeIdentity} tab="apple-cards" />
          ) : (
            <AppleSourceCardsPage />
          )
        ) : params.has('scopeBrand') || params.has('scopeAccount') ? (
          <ScopedCards key={scopeIdentity} tab="google-cards" />
        ) : (
          <GoogleSourceCardsPage />
        )}
      </TabsContent>
    </Tabs>
  );
}

function ScopedCards({ tab }: { tab: 'apple-cards' | 'google-cards' }): JSX.Element {
  const [params] = useSearchParams();
  const brand = params.get('scopeBrand');
  const key = params.get('scopeAccount');
  const identity = `${brand ?? ''}\u0000${key ?? ''}`;
  const [held, setHeld] = useState<{ identity: string; result: AccountContentResult } | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useSourceDataChanged((change) => {
    if (!held?.result.members.some((member) => member.accountId === change.accountId)) return;
    setHeld(null);
    setRevision((value) => value + 1);
  });
  useEffect(() => {
    if (!isBrandId(brand) || !key) return;
    let live = true;
    setError('');
    void brief()
      .readAccountContent({ brand, key, limit: 1 })
      .then((result) => {
        if (live) setHeld({ identity, result });
      })
      .catch(() => {
        if (live) setError('Account cards are unavailable.');
      });
    return () => {
      live = false;
    };
  }, [brand, key, identity, revision]);
  if (!isBrandId(brand) || !key) return <p role="status">This account is not available in Content.</p>;
  if (error) return <p role="alert">{error}</p>;
  const result = held?.identity === identity ? held.result : null;
  if (!result) return <p role="status">Loading cards…</p>;
  if (result.state === 'pending-removal')
    return <p role="status">This account is being removed. Its cards are unavailable until cleanup finishes.</p>;
  if (result.state === 'outside-mode') return <p role="status">This account is outside the current account mode.</p>;
  if (result.state !== 'available' && result.state !== 'retained')
    return <p role="status">This account is not available in Content.</p>;
  const source = tab === 'apple-cards' ? 'apple-contacts' : 'google-contacts';
  const card = result.cards.find((item) => item.source === source);
  if (!card) return <p role="status">This account has no {tab === 'apple-cards' ? 'Apple' : 'Google'} cards.</p>;
  return tab === 'apple-cards' ? (
    <AppleSourceCardsPage scopeAccountId={card.accountId} />
  ) : (
    <GoogleSourceCardsPage scopeAccountId={card.accountId} />
  );
}

/** Old card URLs remain usable and preserve their source-specific selectors. */
export function LegacyCardRedirect({ tab }: { tab: 'apple-cards' | 'google-cards' }): JSX.Element {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return <Navigate replace to={`/content?${params.toString()}`} />;
}
