/** The screens the browser preview fills with data; other routes show loading states. */
const conversation = (source: string, accountId: string, id: string): string =>
  encodeURIComponent(JSON.stringify({ source, accountId, identity: { kind: 'native', id } }));

export const PREVIEW_ROUTES = [
  { path: '/', label: 'Priorities' },
  { path: '/inbox', label: 'Inbox' },
  // All with the Starred filter, and with Unread and Starred on (move-unread-starred-to-filters).
  { path: '/inbox/starred', label: 'Inbox, Starred on' },
  { path: '/inbox/starred?unread=1', label: 'Inbox, Unread and Starred on' },
  {
    path: `/inbox?record=preview-gmail-roadmap&group=${conversation('gmail', 'preview-gmail', 'thread-roadmap')}`,
    label: 'Inbox, an email open',
  },
  {
    path: `/inbox?record=preview-imessage-sam&group=${conversation('imessage', 'preview-imessage', 'chat-sam')}`,
    label: 'Inbox, a chat open',
  },
  { path: '/contacts?view=review', label: 'People, Review' },
  { path: '/contacts?view=attention', label: 'People, Attention rules' },
  { path: '/contacts?view=attention&rules=messages', label: 'People, Message types' },
  // A People address always names its tab: the page writes the tab it resolved into a bare address.
  { path: '/contacts?view=all', label: 'People' },
  { path: '/contacts?view=all&list=groups', label: 'People, Groups' },
  { path: '/contact/preview-contact-maya', label: 'A person' },
  { path: '/content', label: 'Content' },
  { path: '/content/preview-obsidian-inbox-principles', label: 'A record' },
  { path: '/ask', label: 'Ask' },
  { path: '/settings/general', label: 'Settings' },
] as const;

/** Share named screen examples with the component catalog. */
export function previewRoute(label: (typeof PREVIEW_ROUTES)[number]['label']): string {
  return PREVIEW_ROUTES.find((route) => route.label === label)!.path;
}
