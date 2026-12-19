// The web client of the worker fixture. Each click starts 1 dedicated worker of the variant that the address names.
// A worker sends 1 history request with the client's own secret header, as the Teams client's workers do.
const params = new URL(location.href).searchParams;
const variant = params.get('variant') || 'classic';
const policy =
  variant === 'trusted-types' ? trustedTypes.createPolicy('teams', { createScriptURL: (url) => url }) : null;
const BLOB_SOURCE = `
  const TOKEN = 'Bearer worker-secret-4b8e1f';
  setTimeout(() => {
    fetch(self.location.origin + '/api/chatsvc/emea/v1/users/ME/conversations/19%3Aobserved%40thread.v2/messages?view=x&pageSize=20&startTime=1', { headers: { authorization: TOKEN } });
  }, 300);
`;
const workers = [];
function start() {
  const n = workers.length;
  const script = (mode) => `/v2/worker/history.js?mode=${mode}`;
  let worker;
  if (variant === 'module') worker = new Worker('/v2/worker/history-module.js', { type: 'module' });
  else if (variant === 'blob')
    worker = new Worker(URL.createObjectURL(new Blob([BLOB_SOURCE], { type: 'text/javascript' })));
  else if (variant === 'trusted-types') worker = new Worker(policy.createScriptURL(script('global')));
  // The first worker ends after its request; the next one stays.
  else if (variant === 'ending') worker = new Worker(script(n === 0 ? 'ending' : 'global'));
  else if (variant === 'always-ending') worker = new Worker(script('ending'));
  else if (variant === 'nested') worker = new Worker('/v2/worker/nested.js?child=global');
  else if (variant === 'nested-saved') worker = new Worker('/v2/worker/nested.js?child=saved');
  else if (variant === 'subframe') {
    const frame = document.createElement('iframe');
    frame.src = '/subframe.html';
    document.body.appendChild(frame);
    return;
  } else if (variant === 'cross')
    worker = new Worker(`${script('cross')}&other=${encodeURIComponent(params.get('other'))}`);
  else worker = new Worker(script(variant === 'classic' ? 'global' : variant));
  workers.push(worker);
}
document.getElementById('start').addEventListener('click', start);

// A client whose service worker answers its worker scripts: it serves the script without the query it was asked for.
if (variant === 'service-worker') navigator.serviceWorker.register('/sw.js');

// A client that sends 1 chat-service request from the page early in its load, as the cold Teams client sends
// `GET …/users/ME/properties`, then `flood` other page calls. The title says when they are done. `#flood` sends 250 more.
const flood = (count, title) =>
  Promise.all(Array.from({ length: count }, (_, i) => fetch(`/api/other/${i}`).catch(() => undefined))).then(() => {
    document.title = title;
  });
if (variant === 'early-properties') {
  fetch('/api/chatsvc/emea/v1/users/ME/properties', { headers: { authorization: 'Bearer worker-secret-4b8e1f' } })
    .catch(() => undefined)
    .then(() => flood(Number(params.get('flood') || 0), 'ready'));
  const button = document.createElement('button');
  button.id = 'flood';
  button.addEventListener('click', () => flood(250, 'flooded'));
  document.body.appendChild(button);
}

// A client that sends the history request from the page itself.
document.getElementById('page-fetch').addEventListener('click', () => {
  fetch('/api/chatsvc/emea/v1/users/ME/conversations/19%3Aobserved%40thread.v2/messages?view=x&pageSize=20', {
    headers: { authorization: 'Bearer worker-secret-4b8e1f' },
  });
});
