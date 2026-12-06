import { createServer } from 'node:net';

/**
 * A TCP port that was free on 127.0.0.1 a moment ago, for a runtime Brief spawns (self-contained-mac-install D4, D5).
 * Another process can still take it before the child binds, so callers retry once on a new port when the child
 * reports the address in use.
 */
export function freeLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('free-port-unavailable'))));
    });
  });
}
