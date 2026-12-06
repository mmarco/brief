type NavigationScreen = { screenKey: string; label: string };

/** A logical screen excludes filters and paging but includes the reader's scoped owner. */
export function describeNavigationScreen(href: string): NavigationScreen {
  const url = new URL(href, 'http://brief.local');
  const segments = url.pathname.split('/').filter(Boolean);
  const [family, first, second, third] = segments;
  if (family === 'ask') {
    if (second === 'sources' && third) return { screenKey: `saved:${first}/${third}`, label: 'Saved source' };
    const thread = url.searchParams.get('thread');
    if (thread) return { screenKey: `ask-reader:${first ?? 'new'}/${thread}`, label: 'Saved source' };
    return { screenKey: `ask:${first ?? 'new'}`, label: 'Ask' };
  }
  // A record cited in the Assistant dock (pages/CitedSourcePage.tsx): each citation is a screen, so it extends the trail.
  if (family === 'cited' && first)
    return { screenKey: `cited:${first}/${url.searchParams.get('thread') ?? ''}`, label: 'Cited source' };
  if (family === 'chat' && first === 'conversation' && second && third) {
    return {
      screenKey: `conversation:${url.searchParams.get('source') ?? ''}/${second}/${third}`,
      label: 'Conversation',
    };
  }
  if (family === 'inbox') {
    const draft = url.searchParams.get('draft');
    // New message and each Edit draft (add-gmail-compose): screens of their own, named by the draft's record id only
    // and prefixed, so a draft whose id is `new` never shares New message's screen.
    if (first === 'compose')
      return draft && draft.length <= 1024
        ? { screenKey: `inbox-compose:draft:${draft}`, label: 'Edit draft' }
        : { screenKey: 'inbox-compose:new', label: 'New message' };
    const record = url.searchParams.get('record');
    if (record)
      return {
        screenKey: `inbox-reader:${url.searchParams.get('source') ?? ''}/${url.searchParams.get('account') ?? ''}/${record}`,
        label: 'Record',
      };
    if (first === 'drafts' && draft && draft.length <= 1024)
      return { screenKey: `inbox-draft:${draft}`, label: 'Draft' };
    const labels: Record<string, string> = {
      unread: 'Unread',
      threads: 'Threads',
      starred: 'Starred',
      drafts: 'Drafts',
      sent: 'Sent',
    };
    return { screenKey: 'inbox', label: labels[first ?? ''] ?? 'Inbox' };
  }
  if (family === 'knowledge') {
    const item = url.searchParams.get('item');
    if (item && item.length <= 2048 && url.searchParams.get('sourceMessage') === '1')
      return { screenKey: `knowledge-source:${item}`, label: 'Source message' };
    return item && item.length <= 2048
      ? { screenKey: `knowledge-reader:${item}`, label: 'Knowledge item' }
      : { screenKey: 'knowledge', label: 'Knowledge' };
  }
  if (family === 'contact' && first) return { screenKey: `contact:${first}`, label: 'Contact' };
  if (family === 'content' && first) return { screenKey: `record:${first}`, label: 'Record' };
  if (family === 'content') return { screenKey: 'content', label: 'Content' };
  if (family === 'contacts')
    return { screenKey: `contacts:${first ?? 'list'}`, label: first === 'groups' ? 'Groups' : 'People' };
  if (family === 'search') return { screenKey: 'search', label: 'Search' };
  if (family === 'settings') return { screenKey: `settings:${first ?? 'list'}`, label: 'Settings' };
  if (family === 'chat' && first === 'new' && url.searchParams.get('compose') === 'message')
    return { screenKey: 'message:new', label: 'New message' };
  if (family === 'chat') return { screenKey: `chat:${first ?? 'unread'}`, label: 'Chat' };
  // The home route, and the old Today address, which the catch-all also opens on Priorities (add-inbox-priorities D10).
  if (!family || family === 'today') return { screenKey: 'priorities', label: 'Priorities' };
  return { screenKey: `route:${url.pathname}`, label: 'Page' };
}
