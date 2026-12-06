/**
 * The reader utilityProcess (move-list-reads-off-main): answers the window's
 * Content and Contacts reads from a read-only connection, so a slow query
 * never holds the main process, whose thread also runs the window.
 * Requests are answered one at a time, in order; see reader-protocol.ts.
 */
import { openReadOnly, type Db } from '../../db/index';
import { answerRead, type ReaderReply, type ReaderRequest } from './reader-protocol';
import { describeSyncError } from '../sourceSyncErrors';

export function createReaderWorker(
  db: Db,
  send: (reply: ReaderReply) => void,
): { handle: (msg: ReaderRequest) => void } {
  return { handle: (msg) => send(answerRead(db, msg)) };
}

interface ParentPort {
  on(event: 'message', callback: (event: { data: ReaderRequest }) => void): void;
  postMessage(reply: ReaderReply): void;
}
const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
if (port) {
  // Electron 37+ no longer ends a utilityProcess on an unhandled rejection.
  process.on('unhandledRejection', (reason) => {
    console.error('[reader-worker] unhandled rejection, exiting:', describeSyncError(reason));
    process.exit(1);
  });
  const path = process.env.BRIEF_READER_DB;
  if (!path) throw Error('reader-path-missing');
  const db = openReadOnly(path);
  const worker = createReaderWorker(db, (reply) => port.postMessage(reply));
  port.on('message', (event) => worker.handle(event.data));
  // No SIGTERM handler on purpose: a handler cannot run until a synchronous
  // query returns, so a timed-out reader would outlive its kill while the
  // next read forks another. The default action ends it at once; the
  // read-only connection has nothing to flush.
}
