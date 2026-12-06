import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { resolveTo, UNSAFE_getResolveToMatches } from '@remix-run/router';
import { UNSAFE_RouteContext, UNSAFE_NavigationContext } from 'react-router-dom';
import {
  createPath,
  createSearchParams,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
  type NavigateFunction,
  type NavigateOptions,
  type SetURLSearchParams,
} from 'react-router-dom';
import {
  reduceNavigationHistory,
  type NavigationHistoryState,
  type NavigationIntent,
  type NavigationVisit,
} from './navigationHistory';
import { describeNavigationScreen } from './navigationScreen';
import { beginDocumentEntry, endDocumentEntry } from './launchEntry';
import { rendererPlatform } from './platform';
import { navigationShortcutDelta } from './navigationShortcuts';
import { createNavigationVisitState, type NavigationVisitStateStore } from './navigationVisitState';

const VISIT_TOKEN = '__briefNavigationVisit';
const ROUTE_STATE_SLOT = 'navigation:routeState';
let nextVisitNumber = 0;
const newVisitId = (): string => `visit-${++nextVisitNumber}`;
const routeState = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const hrefOf = (location: { pathname: string; search: string; hash: string }): string =>
  `${location.pathname}${location.search}${location.hash}`;
const stampedState = (
  previous: unknown,
  next: Record<string, unknown> | undefined,
  visitId: string,
): Record<string, unknown> => {
  const state: Record<string, unknown> = { ...routeState(previous), ...next, [VISIT_TOKEN]: visitId };
  for (const [key, value] of Object.entries(state)) if (value === undefined) delete state[key];
  return state;
};

export type NavigationHistoryController = {
  visitId: string;
  back: NavigationVisit | null;
  forward: NavigationVisit | null;
  navigate(href: string, options: { intent: NavigationIntent; state?: Record<string, unknown> }): void;
  go(delta: -1 | 1): void;
  setLabel(label: string): void;
  canonicalizeVisit(visitId: string, destination: { screenKey: string; href: string }): void;
};

/**
 * Asked before an in-window traversal (Back, Forward, ⌘← / ⌘→). Those reach the router as a replace, which route
 * blockers let through, so whatever must decide a leave first (the compose guard, add-gmail-compose R58) decides it
 * here: `blocks` says whether it needs to, and `confirm` answers whether the traversal goes on.
 */
export type HistoryTraversalGate = { blocks(): boolean; confirm(): Promise<boolean> };
type NavigationContextValue = {
  controller: NavigationHistoryController;
  store: NavigationVisitStateStore;
  gate: { current: HistoryTraversalGate | null };
};
const NavigationContext = createContext<NavigationContextValue | null>(null);
const EMPTY_CONTROLLER: NavigationHistoryController = {
  visitId: '',
  back: null,
  forward: null,
  navigate: () => {},
  go: () => {},
  setLabel: () => {},
  canonicalizeVisit: () => {},
};
const EMPTY_STORE = createNavigationVisitState();

export function NavigationHistoryProvider({ children }: { children: React.ReactNode }): JSX.Element {
  const location = useLocation();
  const navigationType = useNavigationType();
  const routerNavigate = useNavigate();
  const initialRef = useRef<NavigationHistoryState | null>(null);
  if (!initialRef.current) {
    const href = hrefOf(location);
    initialRef.current = { visits: [{ id: newVisitId(), ...describeNavigationScreen(href), href }], index: 0 };
    // The document's first visit is an address Brief opened by itself (launch restoration or a crash reload).
    beginDocumentEntry(initialRef.current.visits[0]!.id);
  }
  const [history, setHistory] = useState<NavigationHistoryState>(initialRef.current);
  // Once the active visit is another than the document's first, its entry is over (lib/launchEntry.ts).
  const entryVisitId = initialRef.current.visits[0]!.id;
  const activeVisitId = history.visits[history.index]?.id;
  useEffect(() => {
    if (activeVisitId !== entryVisitId) endDocumentEntry(entryVisitId);
  }, [activeVisitId, entryVisitId]);
  const historyRef = useRef(history);
  const locationRef = useRef(location);
  const routerNavigateRef = useRef(routerNavigate);
  const storeRef = useRef<NavigationVisitStateStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createNavigationVisitState();
    storeRef.current.retain(new Set(initialRef.current.visits.map((visit) => visit.id)));
    storeRef.current.set(initialRef.current.visits[0]!.id, ROUTE_STATE_SLOT, routeState(location.state));
  }
  const store = storeRef.current;
  const pendingRef = useRef<{ id: string; href: string } | null>(null);
  const gateRef = useRef<HistoryTraversalGate | null>(null);
  const observedLocationRef = useRef({ key: location.key, href: hrefOf(location) });
  locationRef.current = location;
  routerNavigateRef.current = routerNavigate;

  const commit = useCallback((action: Parameters<typeof reduceNavigationHistory>[1]): NavigationHistoryState => {
    const next = reduceNavigationHistory(historyRef.current, action);
    if (next !== historyRef.current) {
      historyRef.current = next;
      storeRef.current?.retain(new Set(next.visits.map((visit) => visit.id)));
      setHistory(next);
    }
    return next;
  }, []);

  const navigate = useCallback<NavigationHistoryController['navigate']>(
    (href, options) => {
      const current = historyRef.current.visits[historyRef.current.index]!;
      storeRef.current?.set(current.id, ROUTE_STATE_SLOT, routeState(locationRef.current.state));
      const descriptor = describeNavigationScreen(href);
      const keepIdentity =
        options.intent === 'update' || (options.intent === 'drilldown' && descriptor.screenKey === current?.screenKey);
      const visit: NavigationVisit = {
        id: keepIdentity ? current.id : newVisitId(),
        screenKey: descriptor.screenKey,
        href,
        label: keepIdentity && current.screenKey === descriptor.screenKey ? current.label : descriptor.label,
      };
      const next = commit({ type: 'navigate', intent: options.intent, visit });
      const active = next.visits[next.index]!;
      const nextRouteState = stampedState(locationRef.current.state, options.state, active.id);
      storeRef.current?.set(active.id, ROUTE_STATE_SLOT, nextRouteState);
      pendingRef.current = { id: active.id, href };
      routerNavigateRef.current(href, {
        replace: options.intent === 'update' || keepIdentity,
        state: nextRouteState,
      });
    },
    [commit],
  );

  const traverse = useCallback(
    (delta: -1 | 1): void => {
      const before = historyRef.current;
      const next = commit({ type: 'traverse', delta });
      const active = next.visits[next.index];
      if (!active || next === before) {
        // A boundary is a no-op; no browser navigation is issued.
        return;
      }
      pendingRef.current = { id: active.id, href: active.href };
      routerNavigateRef.current(active.href, {
        replace: true,
        state: stampedState(
          storeRef.current?.get<Record<string, unknown>>(active.id, ROUTE_STATE_SLOT),
          undefined,
          active.id,
        ),
      });
    },
    [commit],
  );
  const go = useCallback<NavigationHistoryController['go']>(
    (delta) => {
      const state = historyRef.current;
      const gate = gateRef.current;
      // At a boundary nothing moves, so nothing is asked either.
      if (!gate?.blocks() || state.index + delta < 0 || state.index + delta >= state.visits.length) {
        traverse(delta);
        return;
      }
      // The history moves only once the gate lets it: kept, nothing changed, and Back and Forward stay as they were.
      // An update of the current visit meanwhile (a label, a canonical address) keeps the traversal; a move does not.
      const from = state.visits[state.index]?.id;
      const to = state.visits[state.index + delta]?.id;
      void gate.confirm().then((leave) => {
        const now = historyRef.current;
        const unmoved =
          now.index === state.index && now.visits[now.index]?.id === from && now.visits[now.index + delta]?.id === to;
        if (leave && unmoved) traverse(delta);
      });
    },
    [traverse],
  );

  const canonicalizeVisit = useCallback<NavigationHistoryController['canonicalizeVisit']>(
    (visitId, destination) => {
      const next = commit({ type: 'canonicalize', visitId, ...destination });
      const active = next.visits[next.index];
      if (active?.id !== visitId) return;
      pendingRef.current = { id: visitId, href: destination.href };
      routerNavigateRef.current(destination.href, {
        replace: true,
        state: stampedState(
          storeRef.current?.get<Record<string, unknown>>(visitId, ROUTE_STATE_SLOT),
          undefined,
          visitId,
        ),
      });
    },
    [commit],
  );

  useLayoutEffect(() => {
    const href = hrefOf(location);
    if (observedLocationRef.current.key === location.key && observedLocationRef.current.href === href) return;
    observedLocationRef.current = { key: location.key, href };
    const token = routeState(location.state)[VISIT_TOKEN];
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending && pending.id === token && pending.href === href) return;
    const current = historyRef.current.visits[historyRef.current.index]!;
    const intent = navigationType === 'REPLACE' && current ? 'update' : 'root';
    const descriptor = describeNavigationScreen(href);
    const next = commit({
      type: 'navigate',
      intent,
      visit: {
        id: intent === 'update' ? current.id : newVisitId(),
        ...descriptor,
        href,
        label: intent === 'update' && current.screenKey === descriptor.screenKey ? current.label : descriptor.label,
      },
    });
    storeRef.current?.set(next.visits[next.index]!.id, ROUTE_STATE_SLOT, routeState(location.state));
  }, [location, navigationType, commit]);

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const delta = navigationShortcutDelta(event, rendererPlatform());
      if (delta === null) return;
      const state = historyRef.current;
      if (state.index + delta < 0 || state.index + delta >= state.visits.length) return;
      event.preventDefault();
      go(delta);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [go]);

  const active = history.visits[history.index]!;
  const setLabel = useCallback(
    (label: string) => {
      commit({ type: 'label', visitId: active.id, label });
    },
    [active.id, commit],
  );
  const controller: NavigationHistoryController = {
    visitId: active.id,
    back: history.visits[history.index - 1] ?? null,
    forward: history.visits[history.index + 1] ?? null,
    navigate,
    go,
    setLabel,
    canonicalizeVisit,
  };
  return (
    <NavigationContext.Provider value={{ controller, store, gate: gateRef }}>{children}</NavigationContext.Provider>
  );
}

export function useNavigationHistory(): NavigationHistoryController {
  const value = useContext(NavigationContext);
  return value?.controller ?? EMPTY_CONTROLLER;
}

export function useOptionalNavigationHistory(): NavigationHistoryController | null {
  return useContext(NavigationContext)?.controller ?? null;
}

/** Installs the window's one traversal gate while mounted; without the history provider it does nothing. */
export function useHistoryTraversalGate(gate: HistoryTraversalGate): void {
  const holder = useContext(NavigationContext)?.gate;
  useEffect(() => {
    if (!holder) return;
    holder.current = gate;
    return () => {
      if (holder.current === gate) holder.current = null;
    };
  }, [holder, gate]);
}

export function useNavigationVisitStore(): NavigationVisitStateStore {
  const value = useContext(NavigationContext);
  return value?.store ?? EMPTY_STORE;
}

export function useNavigationVisitState<T>(slot: string): [T | undefined, (value: T) => void] {
  const value = useContext(NavigationContext);
  const visitId = value?.controller.visitId;
  const [, refresh] = useState(0);
  const set = useCallback(
    (next: T) => {
      if (!value || !visitId) return;
      value.store.set(visitId, slot, next);
      refresh((revision) => revision + 1);
    },
    [value?.store, visitId, slot],
  );
  return [value && visitId ? value.store.get<T>(visitId, slot) : undefined, set];
}

export function useNavigationNavigate(intent: NavigationIntent): NavigateFunction {
  const nativeNavigate = useNavigate();
  const controller = useOptionalNavigationHistory();
  const location = useLocation();
  // Reuse the installed router's resolver so route and path relatives agree
  // with the Link href and native useNavigate, including splat-route flags.
  const { matches } = useContext(UNSAFE_RouteContext);
  const { future } = useContext(UNSAFE_NavigationContext);
  const resolvingMatches = matches.map((match) => ({ ...match, route: { path: match.route.path ?? '' } }));
  const routePathnames = JSON.stringify(UNSAFE_getResolveToMatches(resolvingMatches, future.v7_relativeSplatPath));
  return useCallback(
    ((to: string | number | Parameters<NavigateFunction>[0], options?: NavigateOptions) => {
      if (!controller) {
        if (typeof to === 'number') return nativeNavigate(to);
        return nativeNavigate(to, options);
      }
      if (typeof to === 'number') {
        const step: -1 | 1 = to < 0 ? -1 : 1;
        for (let index = 0; index < Math.abs(to); index += 1) controller.go(step);
        return;
      }
      const href = createPath(
        resolveTo(to, JSON.parse(routePathnames) as string[], location.pathname, options?.relative === 'path'),
      );
      controller.navigate(href, { intent: options?.replace ? 'update' : intent, state: routeState(options?.state) });
    }) as NavigateFunction,
    [controller?.navigate, controller?.go, nativeNavigate, location.pathname, routePathnames, intent],
  );
}

export function useNavigationSearchParams(): ReturnType<typeof useSearchParams> {
  const [params, nativeSet] = useSearchParams();
  const controller = useOptionalNavigationHistory();
  const location = useLocation();
  const set = useCallback<SetURLSearchParams>(
    (nextInit, options) => {
      if (!controller) return nativeSet(nextInit, options);
      const next = typeof nextInit === 'function' ? nextInit(new URLSearchParams(params)) : nextInit;
      const search = createSearchParams(next).toString();
      controller.navigate(`${location.pathname}${search ? `?${search}` : ''}${location.hash}`, {
        intent: 'update',
        state: routeState(options?.state),
      });
    },
    [controller?.navigate, location.pathname, location.hash, nativeSet, params],
  );
  return [params, set];
}
