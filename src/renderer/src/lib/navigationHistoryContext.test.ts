// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Router, createPath, useLocation, useNavigate, type Navigator, type To } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationVisitState,
  useNavigationNavigate,
  useNavigationSearchParams,
} from './navigationHistoryContext';

type Controller = ReturnType<typeof useNavigationHistory>;
let controller: Controller;
let location: ReturnType<typeof useLocation>;
let draft: ReturnType<typeof useNavigationVisitState<string>>;
let navigateAsRoot: ReturnType<typeof useNavigationNavigate>;
let params: ReturnType<typeof useNavigationSearchParams>;
let root: Root;
let host: HTMLDivElement;
let nativeNavigate: ReturnType<typeof useNavigate>;

function Probe(): null {
  controller = useNavigationHistory();
  location = useLocation();
  nativeNavigate = useNavigate();
  draft = useNavigationVisitState<string>('draft');
  navigateAsRoot = useNavigationNavigate('root');
  params = useNavigationSearchParams();
  return null;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        {
          initialEntries: ['/ask/question'],
          future: { v7_startTransition: true, v7_relativeSplatPath: true },
        },
        React.createElement(NavigationHistoryProvider, null, React.createElement(Probe)),
      ),
    );
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe('NavigationHistoryProvider', () => {
  it('starts a new root for an external POP that reuses the router location key', async () => {
    let changeHashRoute: (href: string) => void = () => {};
    function SameKeyRouter(): JSX.Element {
      const [route, setRoute] = React.useState({
        pathname: '/today',
        search: '',
        hash: '',
        state: null as unknown,
        key: 'default',
      });
      const change = (href: string, state: unknown): void => {
        const next = new URL(href, 'http://brief.local');
        setRoute({ pathname: next.pathname, search: next.search, hash: next.hash, state, key: 'default' });
      };
      changeHashRoute = (href) => change(href, null);
      const navigator: Navigator = {
        createHref: (to: To) => (typeof to === 'string' ? to : createPath(to)),
        push: (to, state) => change(typeof to === 'string' ? to : createPath(to), state),
        replace: (to, state) => change(typeof to === 'string' ? to : createPath(to), state),
        go: () => {},
      };
      return React.createElement(
        Router,
        { navigator, location: route },
        React.createElement(NavigationHistoryProvider, null, React.createElement(Probe)),
      );
    }
    await act(async () => {
      root.render(React.createElement(SameKeyRouter));
    });
    const todayId = controller.visitId;
    await act(async () => {
      changeHashRoute('/content?source=gmail');
    });
    expect(location.pathname + location.search).toBe('/content?source=gmail');
    expect(controller.visitId).not.toBe(todayId);
    expect(controller.back).toBeNull();
    await act(async () => {
      controller.navigate('/content/record', { intent: 'drilldown' });
    });
    expect(controller.back?.href).toBe('/content?source=gmail');
    await act(async () => {
      controller.go(-1);
    });
    expect(location.pathname + location.search).toBe('/content?source=gmail');
  });
  it('offers a harmless empty facade to standalone component tests', () => {
    function OutsideProbe(): JSX.Element {
      const history = useNavigationHistory();
      return React.createElement('span', null, history.back?.label ?? 'root');
    }
    expect(renderToStaticMarkup(React.createElement(OutsideProbe))).toBe('<span>root</span>');
  });
  it('appends drill-downs, replaces on traversal and returns the original visit ID', async () => {
    const askId = controller.visitId;
    await act(async () => {
      controller.navigate('/content/a', { intent: 'drilldown' });
    });
    const readerId = controller.visitId;
    expect(controller.back?.id).toBe(askId);
    await act(async () => {
      controller.go(-1);
    });
    expect(controller.visitId).toBe(askId);
    expect(location.pathname).toBe('/ask/question');
    expect(controller.forward?.id).toBe(readerId);
    await act(async () => {
      controller.go(1);
    });
    expect(controller.visitId).toBe(readerId);
    expect(location.pathname).toBe('/content/a');
  });

  it('resets on same-address root and unknown native POP', async () => {
    await act(async () => {
      controller.navigate('/content/a', { intent: 'drilldown' });
    });
    await act(async () => {
      controller.navigate('/content/a', { intent: 'root' });
    });
    expect(controller.back).toBeNull();
    await act(async () => {
      controller.navigate('/contact/a', { intent: 'drilldown' });
    });
    await act(async () => {
      nativeNavigate(-1);
    });
    expect(controller.back).toBeNull();
  });

  // Value: protects=Back to the home route names that visit Priorities (app-navigation-history "History label");
  // fails_when=the trail labels the home visit Today; why_new=add-inbox-priorities 5.1
  it('names a visit to the home route Priorities', async () => {
    await act(async () => {
      controller.navigate('/', { intent: 'root' });
    });
    await act(async () => {
      controller.navigate('/contacts', { intent: 'drilldown' });
    });
    expect(controller.back).toMatchObject({ href: '/', screenKey: 'priorities', label: 'Priorities' });
    await act(async () => {
      controller.go(-1);
    });
    expect(location.pathname).toBe('/');
    await act(async () => {
      controller.go(1);
    });
    expect(controller.back?.label).toBe('Priorities');
  });

  it('keeps an Inbox draft separate from its originating Drafts list', async () => {
    await act(async () => {
      controller.navigate('/inbox/drafts?only=messaging', { intent: 'root' });
    });
    const listVisit = controller.visitId;
    await act(async () => {
      controller.navigate('/inbox/drafts?only=messaging&draft=d1', { intent: 'drilldown' });
    });
    expect(controller.visitId).not.toBe(listVisit);
    expect(controller.back).toMatchObject({ id: listVisit, label: 'Drafts' });
    await act(async () => {
      controller.go(-1);
    });
    expect(location.pathname + location.search).toBe('/inbox/drafts?only=messaging');
    expect(controller.forward?.href).toBe('/inbox/drafts?only=messaging&draft=d1');
    await act(async () => {
      controller.go(1);
    });
    expect(location.search).toBe('?only=messaging&draft=d1');
  });

  it('preserves route state and visit metadata through update and query cleanup', async () => {
    await act(async () => {
      controller.navigate('/ask/question?thread=copy', {
        intent: 'update',
        state: { draft: 'one', peopleReturn: { listKey: 'list' }, returnTo: '/content', focusReply: 'm1' },
      });
    });
    const id = controller.visitId;
    await act(async () => {
      draft[1]('unsent');
    });
    await act(async () => {
      params[1]({ page: '2' }, { replace: true });
    });
    expect(controller.visitId).toBe(id);
    expect(location.search).toBe('?page=2');
    expect(draft[0]).toBe('unsent');
    expect(location.state).toMatchObject({
      draft: 'one',
      peopleReturn: { listKey: 'list' },
      returnTo: '/content',
      focusReply: 'm1',
    });
  });

  it('restores each held visit’s own route-state payload on Back and Forward', async () => {
    await act(async () => {
      controller.navigate('/ask/question', {
        intent: 'update',
        state: { draft: 'unsent', peopleReturn: { listKey: 'ask-list' } },
      });
    });
    await act(async () => {
      controller.navigate('/content/a', {
        intent: 'drilldown',
        state: { draft: undefined, returnTo: '/ask/question', focusReply: 'reply-a' },
      });
    });
    expect(location.state).toMatchObject({ returnTo: '/ask/question', focusReply: 'reply-a' });
    expect((location.state as Record<string, unknown>).draft).toBeUndefined();
    await act(async () => {
      controller.go(-1);
    });
    expect(location.state).toMatchObject({ draft: 'unsent', peopleReturn: { listKey: 'ask-list' } });
    expect((location.state as Record<string, unknown>).returnTo).toBeUndefined();
    await act(async () => {
      controller.go(1);
    });
    expect(location.state).toMatchObject({ returnTo: '/ask/question', focusReply: 'reply-a' });
    expect((location.state as Record<string, unknown>).draft).toBeUndefined();
  });

  it('binds label and state setters to their originating visit', async () => {
    const fromA = draft[1];
    const labelA = controller.setLabel;
    const aId = controller.visitId;
    await act(async () => {
      controller.navigate('/content/b', { intent: 'drilldown' });
    });
    await act(async () => {
      fromA('late draft');
      labelA('Late Ask');
    });
    expect(draft[0]).toBeUndefined();
    expect(controller.visitId).not.toBe(aId);
    expect(controller.back?.label).toBe('Late Ask');
    await act(async () => {
      controller.navigate('/content/b', { intent: 'root' });
    });
    await act(async () => {
      fromA('resurrected');
      labelA('Resurrected');
    });
    expect(controller.back).toBeNull();
    expect(draft[0]).toBeUndefined();
  });

  it('canonicalizes an inactive held visit without moving the active destination', async () => {
    const askId = controller.visitId;
    await act(async () => {
      controller.navigate('/content/a', { intent: 'drilldown' });
    });
    await act(async () => {
      controller.canonicalizeVisit(askId, { screenKey: 'ask:saved', href: '/ask/saved' });
    });
    expect(location.pathname).toBe('/content/a');
    expect(controller.back?.href).toBe('/ask/saved');
    await act(async () => {
      controller.go(-1);
    });
    expect(location.pathname).toBe('/ask/saved');
    expect(controller.visitId).toBe(askId);
  });

  it('classifies facade navigation and keeps callbacks stable through label updates', async () => {
    const firstNavigate = navigateAsRoot;
    await act(async () => {
      controller.setLabel('Ask: question');
    });
    expect(navigateAsRoot).toBe(firstNavigate);
    await act(async () => {
      navigateAsRoot('/content/a');
    });
    expect(controller.back).toBeNull();
    await act(async () => {
      navigateAsRoot('/content/a?selected=2', { replace: true });
    });
    expect(controller.back).toBeNull();
    await act(async () => {
      navigateAsRoot(-1);
    });
    expect(controller.back).toBeNull();
  });
});
