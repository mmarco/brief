/**
 * The compose form, the list rows and the thread view of the fixture Gmail web app (add-browser-session-sources D6).
 * They have the selectors and the behavior of the real web app on 2026-12-06 (`../../composeForm.ts`):
 *
 * - `#inbox?compose=new` opens a new form in a `[role=dialog]` with a hidden `input[name=draft]` that holds the
 *   draft's sync id (`#msg-a:r<decimal>`) from the start.
 * - A typed address stays typed text in `input[aria-label="To recipients"]` until the form saves; the save takes it,
 *   and the form then shows it as a chip (`[data-hovercard-id]`). Backspace in an empty recipient input removes the
 *   last chip. `[aria-label^="Add Cc recipients"]` and `[aria-label^="Add Bcc recipients"]` show those fields.
 * - The body (`div[aria-label="Message Body"][role=textbox]`) takes a paste with HTML. The file input
 *   (`input[type=file][name=Filedata]`) adds files; each file has a `Remove attachment` control.
 * - The form saves itself shortly after each change, and on `Save & close`. `Discard draft` deletes the draft. `Send`
 *   sends it. The controls act on a dispatched mouse sequence.
 * - A search route lists `tr.zA` rows with `[data-thread-id="#thread-…"]` and a star control. A click on a row opens a
 *   thread of drafts only in its form, and any other thread in its thread view: 1 `[data-legacy-message-id]` box for
 *   each message with its own star, Reply and Forward controls, and the thread's saved reply drafts inline. The thread
 *   view marks the thread's unread messages as read, as the real one does.
 *
 * The page's own state-changing calls keep the fixture's object form (`action`); their answers have the real form
 * that Brief reads (`savedDraftIn`). Brief never reads a request of the page.
 *
 * Two layouts: `visible` puts a new or reopened form in a `[role=dialog]`; `hidden` puts it in a `[role=region]` in
 * the main area, as a hidden window can lay it out.
 */
export type ComposeLayout = 'visible' | 'hidden';

/** The page script. `extra` is a recipient that a reopened form shows beside the draft's own. */
export function composeScript(o: {
  layout: ComposeLayout;
  extraRecipient: string | null;
  extraField?: 'to' | 'cc' | 'bcc';
  disabledSend: boolean;
}): string {
  return `
(function () {
  const LAYOUT = ${JSON.stringify(o.layout)};
  const EXTRA = ${JSON.stringify(o.extraRecipient)};
  const EXTRA_FIELD = ${JSON.stringify(o.extraField ?? 'to')};
  const DISABLED = ${JSON.stringify(o.disabledSend)};
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const act = (body) =>
    fetch(SYNC + 's?hl=en&c=' + Math.floor(Math.random() * 1e6), {
      method: 'POST',
      headers: { 'x-framework-xsrf-token': XSRF, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const view = (threadSync) =>
    fetch(SYNC + 'fd?hl=en&c=' + Math.floor(Math.random() * 1e6), {
      method: 'POST',
      headers: { 'x-framework-xsrf-token': XSRF, 'content-type': 'application/json' },
      body: JSON.stringify({ threadView: threadSync }),
    }).then((r) => r.json());
  const onPress = (el, run) => el.addEventListener('click', (e) => { e.preventDefault(); run(); });
  let serial = Math.floor(Math.random() * 1e6);
  // The thread view and a form of the hidden layout go below the list, so a later search still lists its rows.
  const main = () => {
    const area = document.querySelector('[role=main]');
    let view = document.getElementById('view');
    if (!view) {
      view = document.createElement('div');
      view.id = 'view';
      area.appendChild(view);
    }
    return view;
  };

  /** One compose form: a new message, a reopened draft or an answer in a thread. */
  function form(state, placement) {
    const box = document.createElement('div');
    box.className = 'compose';
    const fields = { to: [...state.to], cc: [...state.cc], bcc: [...state.bcc] };
    const field = (name) => {
      const f = document.createElement('div');
      f.setAttribute('name', name);
      f.setAttribute('aria-label', name === 'to' ? 'To' : name === 'cc' ? 'Cc' : 'Bcc');
      const label = name === 'to' ? 'To' : name === 'cc' ? 'Cc' : 'Bcc';
      const render = () => {
        f.querySelectorAll('.chip').forEach((c) => c.remove());
        const input = f.querySelector('input');
        for (const a of fields[name]) {
          const chip = document.createElement('span');
          chip.className = 'chip';
          chip.setAttribute('data-hovercard-id', a);
          chip.textContent = a;
          f.insertBefore(chip, input);
        }
      };
      const input = document.createElement('input');
      input.setAttribute('aria-label', label + ' recipients');
      input.setAttribute('role', 'combobox');
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && input.value === '' && fields[name].length > 0) {
          fields[name].pop();
          render();
          changed();
        }
      });
      input.addEventListener('input', changed);
      f.appendChild(input);
      f.render = render;
      render();
      return f;
    };
    const shown = { to: true, cc: fields.cc.length > 0, bcc: fields.bcc.length > 0 };
    const recipients = document.createElement('div');
    const parts = {};
    for (const name of ['to', 'cc', 'bcc']) {
      parts[name] = field(name);
      if (shown[name]) recipients.appendChild(parts[name]);
    }
    for (const name of ['cc', 'bcc']) {
      const link = document.createElement('span');
      link.setAttribute('role', 'link');
      link.setAttribute('aria-label', 'Add ' + (name === 'cc' ? 'Cc' : 'Bcc') + ' recipients \\u202a(\\u2318\\u21e7' + (name === 'cc' ? 'C' : 'B') + ')\\u202c');
      onPress(link, () => { if (!parts[name].isConnected) recipients.appendChild(parts[name]); });
      recipients.appendChild(link);
    }
    const draft = document.createElement('input');
    draft.type = 'hidden';
    draft.name = 'draft';
    draft.value = '#' + state.draftSync;
    box.appendChild(draft);
    box.appendChild(recipients);
    let subject = null;
    if (!state.answer) {
      subject = document.createElement('input');
      subject.name = 'subjectbox';
      subject.setAttribute('aria-label', 'Subject');
      subject.value = state.subject;
      subject.addEventListener('input', changed);
      box.appendChild(subject);
    }
    const body = document.createElement('div');
    body.setAttribute('aria-label', 'Message Body');
    body.setAttribute('role', 'textbox');
    body.setAttribute('contenteditable', 'true');
    body.innerHTML = state.html || esc(state.text || '');
    body.addEventListener('input', changed);
    body.addEventListener('paste', (e) => {
      const html = e.clipboardData && e.clipboardData.getData('text/html');
      if (!html) return;
      e.preventDefault();
      body.innerHTML = html;
      changed();
    });
    box.appendChild(body);
    const files = [...(state.files || [])];
    const fileList = document.createElement('div');
    const renderFiles = () => {
      fileList.textContent = '';
      files.forEach((f, i) => {
        const chip = document.createElement('div');
        chip.setAttribute('role', 'link');
        chip.setAttribute('aria-label', 'Attachment: ' + f.filename);
        chip.textContent = f.filename;
        const remove = document.createElement('div');
        remove.setAttribute('role', 'button');
        remove.setAttribute('aria-label', 'Remove attachment ' + f.filename);
        onPress(remove, () => { files.splice(i, 1); renderFiles(); changed(); });
        chip.appendChild(remove);
        fileList.appendChild(chip);
      });
    };
    renderFiles();
    box.appendChild(fileList);
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.name = 'Filedata';
    fileInput.multiple = true;
    fileInput.addEventListener('change', async () => {
      for (const file of fileInput.files) {
        const data = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
          reader.readAsDataURL(file);
        });
        files.push({ filename: file.name, mimeType: file.type || 'application/octet-stream', data });
      }
      fileInput.value = '';
      renderFiles();
      changed();
    });
    box.appendChild(fileInput);
    const control = (attrs, text) => {
      const el = document.createElement('div');
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      el.textContent = text;
      return el;
    };
    const send = control({ role: 'button', 'data-tooltip': 'Send \\u202a(\\u2318Enter)\\u202c', 'aria-label': 'Send', 'aria-disabled': DISABLED && state.reopened ? 'true' : 'false' }, 'Send');
    const discard = control({ role: 'button', 'data-tooltip': 'Discard draft \\u202a(\\u2318\\u21e7D)\\u202c', 'aria-label': 'Discard draft' }, '');
    const close = control({ 'aria-label': 'Save & close' }, 'x');
    const foot = document.createElement('div');
    foot.append(send, discard);
    if (!state.answer) foot.append(close);
    box.appendChild(foot);

    // The typed text goes into the recipients when the form saves.
    const take = () => {
      for (const name of ['to', 'cc', 'bcc']) {
        const input = parts[name].querySelector('input');
        const typed = input.value.split(/[,;\\s]+/).filter((v) => v);
        if (typed.length) { fields[name].push(...typed); input.value = ''; parts[name].render(); }
      }
    };
    let timer = null;
    let gone = false;
    let dirty = false;
    function changed() {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => void save(), 400);
    }
    async function save() {
      clearTimeout(timer);
      if (gone) return;
      take();
      dirty = false;
      await act({
        action: 'draft.save',
        draft: {
          draftSync: state.draftSync,
          ...(state.replyTo ? { replyTo: state.replyTo } : {}),
          ...(state.forwardOf ? { forwardOf: state.forwardOf } : {}),
          to: fields.to, cc: fields.cc, bcc: fields.bcc,
          ...(subject ? { subject: subject.value } : {}),
          html: body.innerHTML,
          text: body.innerText,
          attachments: files,
        },
      });
    }
    const leave = () => {
      gone = true;
      box.remove();
      window.removeEventListener('hashchange', onLeave);
      // As the real app: a closed form leaves the address without its compose part.
      if (/\\?compose=/.test(location.hash)) history.replaceState(null, '', location.hash.replace(/\\?compose=.*$/, ''));
    };
    // Leaving the thread saves a changed answer; an unchanged one stays as it is.
    const onLeave = () => { if (state.answer) void (dirty ? save() : Promise.resolve()).then(leave); };
    onPress(close, () => void save().then(leave));
    onPress(discard, () => { gone = true; clearTimeout(timer); void act({ action: 'draft.delete', draftSync: state.draftSync }).then(leave); });
    onPress(send, () => {
      if (send.getAttribute('aria-disabled') === 'true') return;
      void save().then(() => { gone = true; return act({ action: 'draft.send', draftSync: state.draftSync }); }).then(leave);
    });
    if (state.answer) window.addEventListener('hashchange', onLeave);
    if (state.reopened && EXTRA) {
      parts[EXTRA_FIELD].isConnected || recipients.appendChild(parts[EXTRA_FIELD]);
      fields[EXTRA_FIELD] = [...fields[EXTRA_FIELD], EXTRA];
      parts[EXTRA_FIELD].render();
    }
    if (placement === 'inline') {
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', 'Reply');
      main().appendChild(box);
    } else if (LAYOUT === 'visible') {
      box.setAttribute('role', 'dialog');
      document.body.appendChild(box);
    } else {
      box.setAttribute('role', 'region');
      main().replaceChildren(box);
    }
    return box;
  }

  const newDraftSync = () => 'msg-a:r-' + (Date.now() % 1e9) + String(++serial);

  /** A thread opened from a list row: the form of a thread of drafts, otherwise the thread view. */
  async function openThread(threadSync) {
    const answer = await view(threadSync);
    const messages = answer.messages || [];
    if (messages.length === 0) return;
    const drafts = messages.filter((m) => m.draft);
    if (drafts.length === messages.length) {
      const d = drafts[0];
      location.hash = location.hash.replace(/\\?compose=.*$/, '') + '?compose=' + encodeURIComponent(d.syncId);
      form({ ...d, draftSync: d.syncId, reopened: true }, 'own');
      return;
    }
    // The thread view marks its unread messages as read.
    const unread = messages.filter((m) => m.labels.includes('UNREAD')).map((m) => m.hex);
    if (unread.length) await act({ action: 'markRead', ids: unread });
    const list = document.createElement('div');
    list.className = 'thread';
    for (const m of messages.filter((x) => !x.draft)) {
      const box = document.createElement('div');
      box.className = 'adn ads';
      box.setAttribute('data-legacy-message-id', m.hex);
      box.setAttribute('data-message-id', '#' + m.syncId);
      const star = document.createElement('div');
      star.setAttribute('role', 'checkbox');
      star.setAttribute('aria-label', m.labels.includes('STARRED') ? 'Starred' : 'Not starred');
      onPress(star, () => {
        const on = star.getAttribute('aria-label') === 'Not starred';
        void act({ action: 'labels.modify', messageId: m.hex, add: on ? ['STARRED'] : [], remove: on ? [] : ['STARRED'] });
        star.setAttribute('aria-label', on ? 'Starred' : 'Not starred');
      });
      const reply = document.createElement('button');
      reply.setAttribute('aria-label', 'Reply');
      onPress(reply, () => form({
        draftSync: newDraftSync(), answer: true, replyTo: m.hex,
        to: m.labels.includes('SENT') ? m.to : [m.from], cc: [], bcc: [], subject: '', html: '', files: [],
      }, 'inline'));
      const forward = document.createElement('button');
      forward.setAttribute('aria-label', 'Forward');
      onPress(forward, () => form({
        draftSync: newDraftSync(), answer: true, forwardOf: m.hex,
        to: [], cc: [], bcc: [], subject: '', html: '', files: m.files || [],
      }, 'inline'));
      box.append(star, reply, forward);
      list.appendChild(box);
    }
    main().replaceChildren(list);
    for (const d of drafts) form({ ...d, draftSync: d.syncId, answer: true, reopened: true }, 'inline');
  }

  // The rows of a search list: each opens its thread on a click; its star acts without opening it.
  window.__renderRows = (threads) => {
    const rows = document.getElementById('threads');
    rows.textContent = '';
    for (const t of threads) {
      const thread = t[0];
      const messages = thread[4];
      const last = messages[messages.length - 1];
      const row = document.createElement('tr');
      row.className = 'zA';
      const cell = document.createElement('td');
      const id = document.createElement('span');
      id.setAttribute('data-thread-id', '#' + thread[3]);
      id.setAttribute('data-legacy-thread-id', thread[19]);
      id.setAttribute('data-legacy-last-message-id', last[55]);
      id.textContent = messages.map((m) => m[9]).join(' / ');
      cell.appendChild(id);
      const starCell = document.createElement('td');
      const star = document.createElement('span');
      star.setAttribute('role', 'checkbox');
      const starred = messages.some((m) => (m[10] || []).includes('^t'));
      star.setAttribute('aria-label', starred ? 'Starred' : 'Not starred');
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        const on = star.getAttribute('aria-label') === 'Not starred';
        // The row's star adds the star to the last message, and removes every star of the thread.
        const ids = on ? [last[55]] : messages.filter((m) => (m[10] || []).includes('^t')).map((m) => m[55]);
        for (const hex of ids)
          void act({ action: 'labels.modify', messageId: hex, add: on ? ['STARRED'] : [], remove: on ? [] : ['STARRED'] });
        star.setAttribute('aria-label', on ? 'Starred' : 'Not starred');
      });
      starCell.appendChild(star);
      row.append(cell, starCell);
      row.addEventListener('click', () => void openThread(thread[3]));
      rows.appendChild(row);
    }
  };

  addEventListener('hashchange', () => {
    if (/[#?]compose=new$/.test(location.hash))
      form({ draftSync: newDraftSync(), to: [], cc: [], bcc: [], subject: '', html: '', files: [] }, 'own');
  });
})();
`;
}
