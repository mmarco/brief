/**
 * /settings and /settings/:section (tighten-manuscript-design,
 * specs/settings-brand-accounts): the Settings list (Brief's pages, then the
 * brands) beside the chosen page. A brand page lists its accounts and the
 * apps Brief reads from each. State and every action live in
 * lib/useSettingsActions.ts, unchanged from the single Settings page,
 * including the Full Disk Access flow:
 *   a. Connect on Messages, the only app that needs FDA → FdaRequestModal (System Settings + relaunch).
 *   b. "Open System Settings" opens the FDA pane; the user toggles Brief on.
 *   c. "Restart Brief" relaunches; evaluateBootFda sets the boot banner, which
 *      BootBannerRedirect brings back here.
 * While FDA is denied, a live watcher catches a grant made without Restart.
 */
import { Button } from '../components/ui/button.js';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { DrilldownLink, RootLink as Link } from '../components/NavigationLink.js';
import { AiSettingsSection } from '../components/AiSettingsSection.js';
import { PeopleSettingsSection } from '../components/PeopleSettingsSection.js';
import { SourceEmbeddingSection } from '../components/SourceEmbeddingSection.js';
import { SourceVersionUpgradeNote } from '../components/SourceVersionUpgradeNote.js';
import { DebugPage } from './DebugPage.js';
import { SettingsList } from '../components/settings/SettingsList.js';
import { AutomaticDownloads } from '../components/settings/AutomaticDownloads.js';
import { brief } from '../lib/brief.js';
import { FileSearch } from '../components/settings/FileSearch';
import { FileSettingsProvider } from '../components/settings/FileAnalysis';
import { BrandPage } from '../components/settings/BrandPage.js';
import { BrowserUpgradeNoticeSlot } from '../components/settings/BrowserUpgradeNotice.js';
import { SettingsDialogs } from '../components/settings/SettingsDialogs.js';
import { Segmented } from '../components/ui/segmented.js';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs.js';
import { setAppearance, useAppearance, type Appearance } from '../lib/appearance.js';
import { useNavigationNavigate } from '../lib/navigationHistoryContext.js';
import { brandViews, settingsSection, BRIEF_SECTIONS, type BriefSection } from '../lib/settingsBrands.js';
import { useSettingsActions } from '../lib/useSettingsActions.js';
import { rendererPlatform } from '../lib/platform';
import { isBrandId } from '../../../shared/web/sourceBrands.js';
import '../styles/settings.css';

declare const __BRIEF_APP_VERSION__: string;

export { CALENDAR_ACCOUNT_STATE } from '../lib/settingsBrands.js';

export function SettingsPage({ diagnostics = false }: { diagnostics?: boolean } = {}): JSX.Element {
  const actions = useSettingsActions();
  const params = useParams<{ section?: string }>();
  const location = useLocation();
  const platform = rendererPlatform();
  const chosen = diagnostics || params.section !== undefined;
  const section = diagnostics ? 'search-and-assistant' : settingsSection(params.section, platform);
  const brands = brandViews(actions.statuses, platform);
  const { prefs, error, banner } = actions;
  if (params.section === 'apple' && platform !== 'darwin') return <Navigate to="/settings/general" replace />;
  if (params.section === 'ask' || params.section === 'search') {
    const tab = params.section === 'ask' ? 'ai-provider' : 'search';
    return <Navigate to={`/settings/search-and-assistant?tab=${tab}`} replace />;
  }

  return (
    <FileSettingsProvider>
      <main className="settings-page" data-testid="settings-page" data-chosen={chosen}>
        <div className="settings-page__panes">
          <SettingsList
            current={section}
            brands={brands}
            availability={actions.statusAvailability}
            syncStatuses={actions.syncStatuses}
            syncStale={actions.syncStale}
            syncLoaded={actions.syncLoaded !== false}
          />
          <div className="settings-page__detail">
            {chosen ? (
              <Link to="/settings" className="settings-page__back">
                ← Settings
              </Link>
            ) : null}
            <BrowserUpgradeNoticeSlot />
            {platform === 'darwin' && banner === 'fda-granted' && (
              <p className="settings-banner" data-testid="boot-banner-success">
                Full Disk Access granted. Select Connect or Reimport on Messages to import messages.
              </p>
            )}
            {platform === 'darwin' && banner === 'fda-still-denied' && (
              <p className="settings-banner settings-banner--error" data-testid="boot-banner-still-denied">
                Brief restarted but Full Disk Access still appears denied. Try toggling Brief off and back on in{' '}
                <strong>System Settings › Privacy &amp; Security › Full Disk Access</strong>, then restart Brief again.
              </p>
            )}
            {platform === 'darwin' && actions.fdaDetected && (
              <div className="settings-banner" data-testid="fda-detected-banner">
                <span>Brief detected Full Disk Access.</span>
                <Button type="button" size="compact" onClick={() => void actions.onRestartFromBanner()}>
                  Restart Brief now
                </Button>
              </div>
            )}
            {error && (
              <p role="alert" className="settings-failure settings-page__error">
                {error}
              </p>
            )}
            {!prefs ? (
              <p role="status">Loading…</p>
            ) : isBrandId(section) ? (
              <>
                {actions.statusAvailability !== 'current' ? (
                  <p role="status" className="settings-note" data-testid="connector-status-availability">
                    {actions.statusAvailability === 'loading'
                      ? 'Loading connector status…'
                      : actions.statuses.length
                        ? 'Connector status unavailable; shown status is stale.'
                        : 'Connector status unavailable.'}
                    {actions.statusAvailability === 'unavailable' ? (
                      <Button type="button" variant="secondary" size="compact" onClick={() => void actions.refresh()}>
                        Retry status
                      </Button>
                    ) : null}
                  </p>
                ) : null}
                <BrandPage
                  key={location.search}
                  brand={brands.find((b) => b.id === section)!}
                  actions={actions}
                  reviewAccount={new URLSearchParams(location.search).get('account')}
                />
              </>
            ) : (
              <BriefPage section={section} diagnostics={diagnostics} prefs={prefs} setPrefs={actions.setPrefs} />
            )}
          </div>
        </div>

        <SettingsDialogs actions={actions} />
      </main>
    </FileSettingsProvider>
  );
}

/** General, People, and Search and Assistant: Brief's own settings, with their saved values unchanged. */
function BriefPage({
  section,
  diagnostics,
  prefs,
  setPrefs,
}: {
  section: BriefSection;
  diagnostics: boolean;
  prefs: NonNullable<ReturnType<typeof useSettingsActions>['prefs']>;
  setPrefs: ReturnType<typeof useSettingsActions>['setPrefs'];
}): JSX.Element {
  const label = BRIEF_SECTIONS.find((s) => s.id === section)!.label;
  return (
    <section
      className="settings-brand"
      aria-labelledby="settings-brief-title"
      data-testid={`settings-brief-${section}`}
    >
      <header className="settings-head">
        <h2 id="settings-brief-title" className="page__title">
          {label}
        </h2>
      </header>
      {section === 'general' ? (
        <GeneralPage />
      ) : section === 'people' ? (
        <PeopleSettingsSection />
      ) : section === 'automatic-downloads' ? (
        <AutomaticDownloads
          overrides={prefs.automaticDownloads ?? {}}
          onSave={async (next) => {
            const saved = await brief().setPreferences({ automaticDownloads: next });
            setPrefs(saved);
            return saved.automaticDownloads ?? {};
          }}
        />
      ) : (
        <AssistantTabs diagnostics={diagnostics} />
      )}
    </section>
  );
}

const assistantTabs = [
  { id: 'search', label: 'Search' },
  { id: 'ai-provider', label: 'AI provider' },
] as const;

/** The former Ask and Inbox priority matching tabs (unify-ai-provider D9): their links open AI provider. */
const FORMER_AI_TABS: readonly string[] = ['ask', 'inbox-priority-matching'];

function AssistantTabs({ diagnostics }: { diagnostics: boolean }): JSX.Element {
  const location = useLocation();
  const navigate = useNavigationNavigate('update');
  const query = new URLSearchParams(location.search);
  const requested = query.get('tab');
  const tab =
    requested !== null && FORMER_AI_TABS.includes(requested)
      ? 'ai-provider'
      : (assistantTabs.find((item) => item.id === requested)?.id ?? 'search');
  // `section=matching`, or the former matching tab, scrolls to the Inbox priority matching section.
  const focus = requested === 'inbox-priority-matching' || query.get('section') === 'matching' ? 'matching' : undefined;
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => navigate(`/settings/search-and-assistant?tab=${value}`, { replace: true })}
    >
      <TabsList variant="scope" aria-label="Search and Assistant">
        {assistantTabs.map(({ id, label }) => (
          <TabsTrigger key={id} value={id}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="search">
        {diagnostics ? (
          <DebugPage embedded />
        ) : (
          <>
            <SourceVersionUpgradeNote />
            <FileSearch />
            <SourceEmbeddingSection />
            <div className="search-line search-rule search-foot">
              <details>
                <summary>How indexing works</summary>
                <div className="search-inset">
                  <p>
                    Brief indexes local files in each account’s import window and all files added directly to Brief.
                    Messages set to Never are skipped.
                  </p>
                  <p>Use the ⋯ menu beside an account to exclude it. Pausing keeps existing matches available.</p>
                  <p>Ask can share matching text with the active AI provider.</p>
                </div>
              </details>
              <DrilldownLink to="/__debug" state={{ settingsDiagnostics: true }}>
                Diagnostics →
              </DrilldownLink>
            </div>
          </>
        )}
      </TabsContent>
      <TabsContent value="ai-provider">
        <AiSettingsSection focus={focus} />
      </TabsContent>
    </Tabs>
  );
}

function GeneralPage(): JSX.Element {
  const appearance = useAppearance();
  const navigate = useNavigate();
  return (
    <>
      <section className="settings-account" aria-labelledby="settings-appearance-heading">
        <header className="settings-account__head">
          <h3 id="settings-appearance-heading" className="settings-account__title">
            Appearance
          </h3>
        </header>
        <div className="settings-permission">
          <div className="settings-app__main">
            <p className="settings-app__name">Theme</p>
            <p className="settings-note">System follows your device’s appearance.</p>
          </div>
          <Segmented<Appearance>
            label="Theme"
            value={appearance}
            onChange={setAppearance}
            testId="settings-appearance"
            options={[
              { value: 'light', label: 'Light', testId: 'appearance-light' },
              { value: 'dark', label: 'Dark', testId: 'appearance-dark' },
              { value: 'system', label: 'System', testId: 'appearance-system' },
            ]}
          />
        </div>
      </section>
      {rendererPlatform() === 'darwin' ? (
        // First-run Setup stays reachable after it was finished or skipped (first-run-setup spec); macOS only.
        <section className="settings-account" aria-labelledby="settings-setup-heading">
          <header className="settings-account__head">
            <h3 id="settings-setup-heading" className="settings-account__title">
              Setup
            </h3>
          </header>
          <div className="settings-permission">
            <div className="settings-app__main">
              <p className="settings-app__name">Guided setup</p>
              <p className="settings-note">Choose sources and set up Ask and Search.</p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => navigate('/setup', { state: { from: 'settings' } })}
              data-testid="settings-run-setup"
            >
              Run setup
            </Button>
          </div>
        </section>
      ) : null}
      <p className="settings-version" data-testid="settings-version">
        Brief v{__BRIEF_APP_VERSION__}
      </p>
    </>
  );
}
