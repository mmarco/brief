import { ConnectionChecks } from '../ConnectionChecks';
import { useFileSettings, providerName } from './FileAnalysis';
import { Fragment, useState, type KeyboardEvent } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import {
  appStatus,
  brandIndexSummary,
  importStatus,
  BRIEF_SECTIONS,
  type AppEntry,
  type BrandView,
  type SettingsSection,
} from '../../lib/settingsBrands.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip.js';
import { StatusMark } from '../StatusMark.js';
import { BrandTile } from './BrandTile.js';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus.js';

type Availability = 'current' | 'loading' | 'unavailable';

function Health({
  name,
  summary,
  apps,
  syncStatuses,
  availability,
  testId,
}: {
  name: string;
  summary: BrandView['summary'];
  apps: readonly AppEntry[];
  syncStatuses: readonly SourceSyncSnapshot[];
  availability: Availability;
  testId?: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const current = availability === 'current';
  const text = current ? summary.text : availability === 'loading' ? 'Checking status' : 'Status unavailable';
  const kind = current ? summary.kind : 'off';
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="settings-health"
          data-availability={availability}
          aria-label={`Show ${name} status: ${text}`}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          data-testid={testId}
        >
          <StatusMark kind={kind}>
            <span className="brief-visually-hidden">{text}</span>
          </StatusMark>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">
        <strong>{name}</strong>
        <div>{text}</div>
        {current &&
          apps.map((entry) => (
            <div key={`${entry.source}:${entry.account?.id ?? entry.retained?.id ?? 'source'}`}>
              {entry.app} ·{' '}
              {
                (
                  importStatus(
                    entry,
                    syncStatuses.find(
                      (row) =>
                        row.source === entry.source && row.accountId === (entry.account?.id ?? entry.retained?.id),
                    ) ?? null,
                  ) ?? appStatus(entry)
                ).text
              }
            </div>
          ))}
      </TooltipContent>
    </Tooltip>
  );
}

export function SettingsList({
  current,
  brands,
  availability = 'current',
  syncStatuses = [],
  syncStale = false,
  syncLoaded,
}: {
  syncStale?: boolean;
  syncLoaded?: boolean;
  current: SettingsSection | null;
  brands: readonly BrandView[];
  availability?: Availability;
  syncStatuses?: readonly SourceSyncSnapshot[];
}): JSX.Element {
  const { status } = useFileSettings();
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a.settings-list__item')];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    event.preventDefault();
    links[(at + (event.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length]?.focus();
  };
  return (
    <nav className="settings-list" aria-label="Settings sections" onKeyDown={onKeyDown} data-testid="settings-list">
      <h1 className="page__title">Settings</h1>
      {BRIEF_SECTIONS.map((section) => (
        <Fragment key={section.id}>
          {section.id === 'people' && <p className="settings-list__group">People and priorities</p>}
          <Link
            to={`/settings/${section.id}${section.id === 'search-and-assistant' ? '?tab=search' : ''}`}
            className="settings-list__item settings-list__item--plain"
            aria-current={current === section.id ? 'page' : undefined}
            data-testid={`settings-section-${section.id}`}
          >
            <span>
              {section.label}
              {section.id === 'search-and-assistant' && status && (
                <small aria-hidden="true" className="file-active-label">
                  Active AI · {providerName(status.vendor)}
                </small>
              )}
            </span>
          </Link>
        </Fragment>
      ))}
      <Link
        to="/contacts?view=attention"
        className="settings-list__item settings-list__item--plain"
        data-testid="settings-section-attention-rules"
      >
        Priority rules
      </Link>
      <p className="settings-list__group">Accounts &amp; sources</p>
      {syncLoaded === false ? (
        <p className="settings-note" role="status">
          Checking connections…
        </p>
      ) : (
        syncLoaded && <ConnectionChecks rows={syncStatuses} stale={syncStale || availability === 'unavailable'} />
      )}
      <TooltipProvider delayDuration={100}>
        {brands.map((brand) => {
          const mark = syncStale
            ? { kind: 'off' as const, text: 'Status unavailable' }
            : brandIndexSummary(brand, syncStatuses);
          const apps = [...brand.mac, ...brand.blocks.flatMap((block) => block.apps)].filter((app) => !app.synthetic);
          const href = `/settings/${brand.id}`;
          return (
            <div key={brand.id} className="settings-list__row">
              <Link
                to={href}
                className="settings-list__item"
                aria-label={`${brand.label}: ${availability === 'current' ? mark.text : availability === 'loading' ? 'Checking status' : 'Status unavailable'}`}
                aria-current={current === brand.id ? 'page' : undefined}
                data-testid={`settings-section-${brand.id}`}
              >
                <BrandTile id={brand.id} label={brand.label} />
                <span className="settings-list__name">{brand.label}</span>
                <small className={`settings-list__summary settings-list__summary--${mark.kind}`}>
                  {availability === 'current'
                    ? mark.text
                    : availability === 'loading'
                      ? 'Checking status'
                      : 'Status unavailable'}
                </small>
              </Link>
              <Health
                name={brand.label}
                summary={mark}
                apps={apps}
                syncStatuses={syncStatuses}
                availability={availability}
                testId={`settings-summary-${brand.id}`}
              />
            </div>
          );
        })}
      </TooltipProvider>
      <Link
        to="/content"
        state={{ listVisit: true }}
        aria-description="Browse imported records"
        className="settings-list__item settings-list__item--plain settings-list__footer"
        data-testid="settings-section-content"
      >
        Browse imported content
      </Link>
    </nav>
  );
}
