// A classic worker of the web client that starts a nested dedicated worker, which sends the history request. Mode
// `nested-saved` starts a nested worker that keeps its own reference to fetch.
const query = new URL(self.location.href).searchParams;
const child = query.get('child') || 'global';
const nested = new Worker(`/v2/worker/history.js?mode=${child}`);
self.nestedWorker = nested;
