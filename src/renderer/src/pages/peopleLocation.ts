/**
 * People's address (restructure-people-three-tabs D1). `/contacts` is the one People route: `view` names the tab,
 * `rules` the Attention rules view, `list` the All contacts list and `focus` the Contact or Group that Manage
 * attention opened. The earlier People, Attention rules and Groups addresses map onto it.
 */
export type PeopleTab = 'review' | 'attention' | 'all';
export type PeopleFocus = { kind: 'contact' | 'group'; id: string };
export interface PeopleLocation {
  tab: PeopleTab;
  rules: 'people' | 'messages';
  list: 'people' | 'groups';
  focus: PeopleFocus | null;
}

/** A scope that belongs to All contacts: an address that carries one and no `view` opens that tab. */
const SCOPE_PARAMS = ['group', 'query', 'filter', 'order', 'list', 'suggestion'];

function focusOf(value: string | null): PeopleFocus | null {
  if (!value) return null;
  const cut = value.indexOf(':');
  const kind = value.slice(0, cut),
    id = value.slice(cut + 1);
  return cut > 0 && id && (kind === 'contact' || kind === 'group') ? { kind, id } : null;
}

/**
 * `reviewCount` is the cached count of decisions that wait, or null while it is not known. An address with no view
 * and no scope opens Review only when the count is known and more than 0, so the tab never changes after the first
 * paint.
 */
export function resolvePeopleLocation(params: URLSearchParams, reviewCount: number | null): PeopleLocation {
  const view = params.get('view');
  const tab: PeopleTab =
    view === 'review' || view === 'attention' || view === 'all'
      ? view
      : SCOPE_PARAMS.some((key) => params.has(key))
        ? 'all'
        : reviewCount !== null && reviewCount > 0
          ? 'review'
          : 'all';
  return {
    tab,
    rules: params.get('rules') === 'messages' ? 'messages' : 'people',
    list: params.get('list') === 'groups' ? 'groups' : 'people',
    focus: tab === 'attention' ? focusOf(params.get('focus')) : null,
  };
}

/** The current address for an earlier People, Attention rules or Groups address; null when it is current already. */
export function legacyPeopleRedirect(pathname: string, params: URLSearchParams): string | null {
  if (pathname === '/attention-rules') {
    const tab = params.get('tab');
    return peopleHref({
      tab: 'attention',
      ...(tab === 'messages' || tab === 'conversations' ? { rules: 'messages' } : {}),
    });
  }
  if (pathname === '/contacts/groups') return peopleHref({ tab: 'all', list: 'groups' });
  if (pathname !== '/contacts') return null;
  const view = params.get('view');
  if (view === 'favorites') return peopleHref({ tab: 'all', group: 'favorites' });
  if (view === 'groups') return peopleHref({ tab: 'all', list: 'groups' });
  if (params.get('status') === 'unknown') {
    const rest = new URLSearchParams(params);
    for (const key of ['status', 'view', 'group']) rest.delete(key);
    const kept = rest.toString();
    return `${peopleHref({ tab: 'all', group: 'unknown' })}${kept ? `&${kept}` : ''}`;
  }
  return null;
}

export function peopleHref(target: {
  tab: PeopleTab;
  rules?: 'people' | 'messages';
  list?: 'people' | 'groups';
  group?: string;
  focus?: PeopleFocus;
}): string {
  const params = new URLSearchParams({ view: target.tab });
  if (target.rules === 'messages') params.set('rules', 'messages');
  if (target.list === 'groups') params.set('list', 'groups');
  if (target.group) params.set('group', target.group);
  if (target.focus) params.set('focus', `${target.focus.kind}:${target.focus.id}`);
  return `/contacts?${params.toString()}`;
}
