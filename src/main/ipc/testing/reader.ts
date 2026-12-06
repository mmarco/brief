/**
 * Test-only: a ReaderPort that answers in-process through the reader's own
 * dispatch (answerRead), so IPC tests exercise the real queries on their
 * in-memory database. Replies go through a structured clone, as they do
 * across the process boundary.
 */
import type { Db } from '../../../db/index';
import { answerRead, type ReaderPort, type ReadName } from '../../workers/reader-protocol';

export function inProcessReader(db: () => Db, reads: ReadName[] = []): ReaderPort {
  let id = 0;
  return {
    read: (name, ...args) => {
      reads.push(name);
      const reply = answerRead(db(), { id: ++id, type: 'read', name, args });
      return reply.type === 'result'
        ? Promise.resolve(structuredClone(reply.value) as never)
        : Promise.reject(new Error(reply.code));
    },
  };
}
