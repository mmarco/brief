// A same-origin subframe of the web client that starts 1 dedicated worker, which sends the history request.
self.subframeWorker = new Worker('/v2/worker/history.js?mode=global');
