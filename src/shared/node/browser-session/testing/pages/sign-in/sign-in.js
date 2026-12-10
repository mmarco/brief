// Records any value typed into a field, and goes on to the app page when the test, as the user, completes the sign-in.
// The state call carries the page's own query: a Google page for one account carries `Email`.
for (const input of document.querySelectorAll('input'))
  input.addEventListener('input', () => fetch('/__fixture/typed', { method: 'POST' }));
(async function poll() {
  for (;;) {
    try {
      const state = await (await fetch(`/__fixture/state${location.search}`)).json();
      if (state.next) return location.replace(state.next);
    } catch {
      // The server is closing.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
})();
