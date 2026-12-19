// A classic worker of the web client. It keeps its own reference to the native fetch before anything else runs, as a
// client library can. Mode `saved` sends with that reference; the other modes look `fetch` up when they send.
const nativeFetch = self.fetch;
const query = new URL(self.location.href).searchParams;
const mode = query.get('mode') || 'global';
const TOKEN = 'Bearer worker-secret-4b8e1f';
const HISTORY =
  '/api/chatsvc/emea/v1/users/ME/conversations/19%3Aobserved%40thread.v2/messages?view=x&pageSize=20&startTime=1';
setTimeout(() => {
  const headers = { authorization: TOKEN };
  if (mode === 'saved') nativeFetch(HISTORY, { headers });
  else if (mode === 'post') fetch(HISTORY, { method: 'POST', headers, body: '{}' });
  else if (mode === 'cross') fetch(`${query.get('other')}${HISTORY}`, { headers }).catch(() => undefined);
  else if (mode === 'lookup')
    // The client's direct-conversation lookup: a GET on the chat service, not on a messages path.
    fetch('/api/chatsvc/emea/v1/users/ME/conversations/19%3Aperson%40unq.gbl.spaces?view=lookupView', { headers });
  else if (mode === 'other-root')
    // A lookup under another API root of the same origin.
    fetch('/api/mt/emea/beta/users/ME/conversations/19%3Aperson%40unq.gbl.spaces?view=lookupView', { headers });
  else if (mode === 'xhr') {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', HISTORY);
    xhr.setRequestHeader('authorization', TOKEN);
    xhr.send();
  } else fetch(HISTORY, { headers });
  if (mode === 'ending') setTimeout(() => self.close(), 200);
}, 300);
