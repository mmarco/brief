export type NavigationIntent = 'root' | 'drilldown' | 'update';

export type NavigationVisit = Readonly<{
  id: string;
  screenKey: string;
  href: string;
  label: string;
}>;

export type NavigationHistoryState = Readonly<{
  visits: readonly NavigationVisit[];
  index: number;
}>;

export type NavigationHistoryAction =
  | { type: 'navigate'; intent: NavigationIntent; visit: NavigationVisit }
  | { type: 'traverse'; delta: -1 | 1 }
  | { type: 'label'; visitId: string; label: string }
  | { type: 'canonicalize'; visitId: string; screenKey: string; href: string };

const MAX_VISITS = 50;

function coalesce(visits: NavigationVisit[], index: number): NavigationHistoryState {
  if (index > 0 && visits[index - 1]!.screenKey === visits[index]!.screenKey) {
    visits.splice(index - 1, 1);
    index -= 1;
  }
  if (index + 1 < visits.length && visits[index + 1]!.screenKey === visits[index]!.screenKey) {
    visits.splice(index + 1, 1);
  }
  return { visits, index };
}

export function reduceNavigationHistory(
  state: NavigationHistoryState,
  action: NavigationHistoryAction,
): NavigationHistoryState {
  if (action.type === 'traverse') {
    const index = state.index + action.delta;
    return index < 0 || index >= state.visits.length ? state : { visits: state.visits, index };
  }
  if (action.type === 'label' || action.type === 'canonicalize') {
    const index = state.visits.findIndex((visit) => visit.id === action.visitId);
    if (index < 0) return state;
    const visits = [...state.visits];
    const current = visits[index]!;
    visits[index] =
      action.type === 'label'
        ? { ...current, label: action.label }
        : { ...current, screenKey: action.screenKey, href: action.href };
    return { visits, index: state.index };
  }
  const { intent, visit } = action;
  if (intent === 'root' || state.index < 0) return { visits: [visit], index: 0 };
  const current = state.visits[state.index]!;
  if (intent === 'update' || current.screenKey === visit.screenKey) {
    const visits = [...state.visits];
    visits[state.index] = { ...current, screenKey: visit.screenKey, href: visit.href, label: visit.label };
    return coalesce(visits, state.index);
  }
  const visits = [...state.visits.slice(0, state.index + 1), visit];
  if (visits.length > MAX_VISITS) visits.shift();
  return { visits, index: visits.length - 1 };
}
