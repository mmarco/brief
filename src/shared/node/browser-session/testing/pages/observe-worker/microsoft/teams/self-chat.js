// The people search and the chat list of a cold Teams client (import-full-teams-history, design decision 8). The
// page sends its chat-service request, `GET …/users/ME/properties`, only after the self-chat ("You") opens, as the
// cold census without the self-chat step showed (task 1.20). Opening a chat sends the client's own read marker for it.
//
// Query: `results` = `one` (default), `two` or `none`; `shown=1` shows the results at once; `leave=<url>` makes the
// page go to `<url>` after the people search gets text. `window.__clicked` holds the label of each clicked element.
const params = new URL(location.href).searchParams;
const results = params.get('results') || 'one';
const TOKEN = 'Bearer worker-secret-4b8e1f';
const SERVICE = '/api/chatsvc/emea/v1/users/ME';
window.__clicked = [];
document.addEventListener(
  'click',
  (event) => {
    const labelled = event.target.closest('[aria-label]');
    window.__clicked.push(labelled ? labelled.getAttribute('aria-label') : event.target.tagName);
  },
  true,
);

/** The client's own read marker of 1 conversation, as Teams sends it when the chat opens. */
const markRead = (conversation) =>
  fetch(`${SERVICE}/conversations/${encodeURIComponent(conversation)}/properties?name=consumptionhorizon`, {
    method: 'PUT',
    headers: { authorization: TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ consumptionhorizon: '1;1;0' }),
  }).catch(() => undefined);

function openChat(name, conversation) {
  const item = document.createElement('li');
  item.setAttribute('aria-label', name);
  item.textContent = name;
  document.getElementById('open-chat').replaceChildren(item);
  markRead(conversation);
}

function openSelf() {
  openChat('Alex Example (You)', '48:notes');
  fetch(`${SERVICE}/properties`, { headers: { authorization: TOKEN } }).catch(() => undefined);
}

function option(label, onClick) {
  const node = document.createElement('div');
  node.setAttribute('role', 'option');
  node.setAttribute('aria-label', label);
  node.textContent = label;
  node.addEventListener('click', onClick);
  return node;
}

function showResults() {
  const list = document.getElementById('results');
  const you = () => option('Person Alex Example (You) Available', openSelf);
  if (results === 'one') list.replaceChildren(you());
  else if (results === 'two') list.replaceChildren(you(), you());
  else
    list.replaceChildren(
      option('Person Other Example Available', () => openChat('Other Example', '19:other@unq.gbl.spaces')),
    );
}

document.getElementById('search').addEventListener('click', () => {
  document.getElementById('people-box').hidden = false;
});
document.getElementById('people').addEventListener('input', () => {
  const leave = params.get('leave');
  if (leave) setTimeout(() => location.assign(leave), 50);
  else setTimeout(showResults, 100);
});
for (const item of document.querySelectorAll('[role="treeitem"]'))
  item.addEventListener('click', () => openChat(item.getAttribute('aria-label'), item.dataset.conversation));
if (params.get('shown') === '1') showResults();
