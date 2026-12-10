import { Fragment, useState, type KeyboardEvent } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { useLocation } from 'react-router-dom';
import {
  appStatus,
  accountGroupSummary,
  BRIEF_SECTIONS,
  type AppEntry,
  type BrandView,
  type SettingsSection,
} from '../../lib/settingsBrands.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip.js';
import { StatusMark } from '../StatusMark.js';
import { Button } from '../ui/button.js';
import { BrandTile } from './BrandTile.js';
import { RepairSignIns, type RepairSignInsProps } from './RepairSignIns.js';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus.js';

type Availability = 'current' | 'loading' | 'unavailable';

function Health({
  name,
  summary,
  apps,
  availability,
  testId,
}: {
  name: string;
  summary: BrandView['summary'];
  apps: readonly AppEntry[];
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
          aria-label={`${name}: ${text}`}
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
            <div key={entry.source}>
              {entry.app} · {appStatus(entry).text}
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
  repair,
  syncStatuses = [],
}: {
  current: SettingsSection | null;
  brands: readonly BrandView[];
  availability?: Availability;
  /** Repair sign-ins for every account that needs sign-in (add-browser-session-sources D17). */
  repair?: RepairSignInsProps;
  syncStatuses?: readonly SourceSyncSnapshot[];
}): JSX.Element {
  const selectedAccount = new URLSearchParams(useLocation().search).get('account');
  const [collapsed, setCollapsed] = useState<Partial<Record<BrandView['id'], boolean>>>({});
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
            {section.label}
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
      {repair ? <RepairSignIns {...repair} /> : null}
      <TooltipProvider delayDuration={100}>
        {brands.map((brand) => {
          const single = brand.blocks.length === 1 && brand.id !== 'apple' ? brand.blocks[0] : undefined;
          const grouped = brand.blocks.length > 1;
          const expanded = collapsed[brand.id] !== true;
          const name = single ? `${brand.label} · ${single.title}` : brand.label;
          const shortName =
            single && brand.id === 'whatsapp' && /\d{4}$/.test(single.title)
              ? `${brand.label} · …${single.title.slice(-4)}`
              : name;
          const mark = single?.summary ?? brand.summary;
          const device = brand.deviceSummary ?? brand.summary;
          const mac = brand.id === 'apple' && brand.mac.length > 0;
          const showMark = !!single || (!brand.blocks.length && !mac);
          const href = `/settings/${brand.id}`;
          const accountHref = (key: string) => `${href}?account=${encodeURIComponent(key)}`;
          const actionable = (summary: BrandView['summary']) =>
            availability === 'current' && ['err', 'need'].includes(summary.kind);
          return (
            <Fragment key={brand.id}>
              <div className="settings-list__row">
                <Link
                  to={single ? accountHref(single.key) : href}
                  className="settings-list__item"
                  aria-label={name}
                  title={name}
                  aria-current={
                    current === brand.id &&
                    (!selectedAccount || (grouped && !expanded) || single?.key === selectedAccount)
                      ? 'page'
                      : undefined
                  }
                  data-testid={`settings-section-${brand.id}`}
                >
                  <BrandTile id={brand.id} label={brand.label} />
                  <span>{shortName}</span>
                  {showMark && actionable(mark) && <small>{mark.text}</small>}
                </Link>
                {showMark && (
                  <Health
                    name={name}
                    summary={mark}
                    apps={single?.apps ?? brand.mac}
                    availability={availability}
                    testId={`settings-summary-${brand.id}`}
                  />
                )}
              </div>
              {grouped && (
                <Button
                  type="button"
                  variant="ghost"
                  className="settings-accounts-toggle"
                  aria-expanded={expanded}
                  aria-controls={`settings-list-accounts-${brand.id}`}
                  onClick={() => setCollapsed((old) => ({ ...old, [brand.id]: !old[brand.id] }))}
                  data-testid={`settings-list-accounts-${brand.id}-toggle`}
                >
                  <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                  {accountGroupSummary(brand, syncStatuses)}
                </Button>
              )}
              {mac && (
                <div className="settings-list__row settings-list__row--account">
                  <Link to={href} className="settings-list__item settings-list__item--plain">
                    Apps{actionable(device) && <small>{device.text}</small>}
                  </Link>
                  <Health
                    name="Apple · Apps"
                    summary={device}
                    apps={brand.mac}
                    availability={availability}
                    testId="settings-summary-apple"
                  />
                </div>
              )}
              {!single && (
                <div id={`settings-list-accounts-${brand.id}`} className="settings-accounts-list">
                  {(!grouped || expanded) &&
                    brand.blocks.map((block) => (
                      <div key={block.key} className="settings-list__row settings-list__row--account">
                        <Link
                          to={accountHref(block.key)}
                          className="settings-list__item settings-list__item--plain"
                          aria-label={`${brand.label} · ${block.title} · ${block.apps.map((app) => app.app).join(', ')}`}
                          aria-current={current === brand.id && selectedAccount === block.key ? 'page' : undefined}
                        >
                          {block.title}
                          {actionable(block.summary) && <small>{block.summary.text}</small>}
                        </Link>
                        <Health
                          name={`${brand.label} · ${block.title}`}
                          summary={block.summary}
                          apps={block.apps}
                          availability={availability}
                        />
                      </div>
                    ))}
                </div>
              )}
            </Fragment>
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
