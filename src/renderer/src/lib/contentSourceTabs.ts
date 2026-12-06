/**
 * Which Content sources get a tab (content-inspection "Content source
 * navigation"; polish-manuscript-red-screens). A source has a tab when it has
 * an account, enabled or retained, or a state that asks the user to act
 * (Calendar access not granted on a Google account, an Apple Calendar account
 * available but not connected, a pending deletion): anything but the one
 * no-account summary a source reports as `not-imported`. The rest are named
 * once, in a "Not connected" line. The selected source always keeps its tab,
 * so a deep link still opens it. Until summaries are read, every source shows,
 * so the tabs never jump from none to some.
 */
import {
  INSPECTION_SOURCES,
  type InspectionSource,
  type InspectionSummary,
} from '../../../shared/web/sourceInspection';

export function hasContentTab(source: InspectionSource, summaries: readonly InspectionSummary[]): boolean {
  return summaries.some(
    (value) => value.source === source && (value.accountId !== null || value.phase !== 'not-imported'),
  );
}

export function contentSourceTabs(
  summaries: readonly InspectionSummary[],
  ready: boolean,
  selected: InspectionSource,
): { tabs: InspectionSource[]; notConnected: InspectionSource[] } {
  if (!ready) return { tabs: [...INSPECTION_SOURCES], notConnected: [] };
  const tabs = INSPECTION_SOURCES.filter((source) => source === selected || hasContentTab(source, summaries));
  return { tabs, notConnected: INSPECTION_SOURCES.filter((source) => !tabs.includes(source)) };
}
