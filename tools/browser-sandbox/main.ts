import './bar.css';
import { createRuntime } from './runtime';
import { createSandbox } from './sandbox';
import { installBrowserEnvironment } from './environment';
import { sampleQuestions, scopedQuestions } from './ask';

if ('brief' in window) throw Error('Open this sandbox in a browser.');
const controls = document.getElementById('sandbox-controls')!;
const status = document.createElement('div');
status.id = 'sandbox-status';
status.setAttribute('role', 'status');
document.body.append(status);
let timer: ReturnType<typeof setTimeout>;
function notify(message: string) {
  status.textContent = message;
  clearTimeout(timer);
  timer = setTimeout(() => {
    status.textContent = '';
  }, 6000);
}
let storage: Storage | null = null;
try {
  storage = sessionStorage;
} catch {
  /* Browser policy can disable storage. */
}
const runtime = createRuntime(storage, new URL('.', location.href).pathname, notify);
controls.innerHTML =
  '<strong>Brief sandbox</strong><span class="sandbox-long">Fictional workspace · simulated actions</span><span class="sandbox-spacer"></span><button type="button" id="sandbox-samples">Sample Ask questions</button><button type="button" id="sandbox-options">Sandbox options</button>';
const dialog = document.createElement('dialog');
controls.append(dialog);
function panel(title: string) {
  dialog.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = title;
  dialog.append(heading);
  dialog.setAttribute('aria-label', title);
  if (!dialog.open) dialog.showModal();
}
function action(label: string, fn: () => void) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.onclick = () => {
    dialog.close();
    fn();
  };
  dialog.append(btn);
}
const platform = runtime.read<'darwin' | 'win32'>('platform', 'darwin');
document.getElementById('sandbox-options')!.onclick = () => {
  panel('Sandbox options');
  action('Replay setup', () => {
    runtime.write('setup', {
      status: 'pending',
      checked: [],
      importWindow: null,
      updatedAt: Date.now(),
      startedFrom: 'first-run',
    });
    location.hash = '/setup';
  });
  action('Deny the next simulated connection', () => {
    runtime.write('denyNextConnection', true);
    location.hash = '/settings';
    notify('The next fixture connection will be denied. Retry it to grant access.');
  });
  action(platform === 'darwin' ? 'Try the Windows interface' : 'Try the macOS interface', () => {
    runtime.write('platform', platform === 'darwin' ? 'win32' : 'darwin');
    location.reload();
  });
  action('Reset this workspace', () => {
    panel('Reset all changes in this tab?');
    action('Reset workspace', () => {
      runtime.reset();
      location.hash = '/';
      location.reload();
    });
    action('Keep changes', () => {});
  });
  action('Close', () => {});
};
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--sandbox-controls-height', controls.offsetHeight + 'px');
}).observe(controls);
const { api, workspace } = createSandbox(runtime, platform);
installBrowserEnvironment(runtime, workspace.now);
Object.defineProperty(window, 'brief', { value: api });
document.getElementById('sandbox-samples')!.onclick = async () => {
  const match = /^#\/contact\/([^?]+)/.exec(location.hash);
  const chatId = /^#\/ask\/([^/?]+)/.exec(location.hash)?.[1];
  const contactId = match?.[1] ?? (chatId ? (await api.getChat(chatId))?.chat.contactId : undefined);
  const contact = workspace.contacts.find((c) => c.id === contactId);
  panel(contact ? 'Sample questions about ' + contact.displayName : 'Sample Ask questions');
  const questions = contact ? scopedQuestions(workspace, contact.id) : sampleQuestions;
  for (const question of questions)
    action(question, () => {
      void api
        .askSend({ chatId: null, parentMessageId: null, question, ...(contact ? { contactId: contact.id } : {}) })
        .then(
          (result) => {
            location.hash = '/ask/' + encodeURIComponent(result.chatId);
          },
          () => notify('This example is unavailable after your changes. Reset the workspace to restore it.'),
        );
    });
  action('Close', () => {});
};
document.addEventListener(
  'click',
  (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement)) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin) {
      event.preventDefault();
      event.stopPropagation();
      notify('External destination simulated. You are still in the fixture workspace.');
    }
  },
  true,
);
await import('../../src/renderer/src/main');
