import type { Db } from '../../db/index';
import type { ChatMarkReadRequest } from './backfill-protocol';
import type { ChatReadJob } from '../../shared/web/chat';
import {
  cancelChatReadJob,
  failChatReadJob,
  snapshotChatReadJob,
  snapshotInboxReadJob,
  stepChatReadJob,
} from '../../db/chat/chatReadJobs';
/** Cooperative local job. Acceptance is the committed snapshot, never the earlier UI click. */
export async function runChatReadWorker(
  db: Db,
  request: ChatMarkReadRequest,
  options: {
    signal: AbortSignal;
    progress: (job: ChatReadJob) => void;
    now?: () => number;
    yield?: () => Promise<void>;
  },
): Promise<ChatReadJob> {
  const now = options.now ?? Date.now,
    yieldTurn = options.yield ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  let job =
    request.action === 'start'
      ? snapshotChatReadJob(db, request.scope, now(), request.conversation)
      : request.action === 'start-inbox'
        ? snapshotInboxReadJob(db, request, now())
        : cancelChatReadJob(db, request.jobId);
  options.progress(job);
  try {
    while (job.state === 'running') {
      await yieldTurn();
      if (options.signal.aborted) {
        job = cancelChatReadJob(db, job.id);
        options.progress(job);
        break;
      }
      job = stepChatReadJob(db, job.id, now());
      options.progress(job);
    }
    return job;
  } catch (error) {
    failChatReadJob(db, job.id);
    throw error;
  }
}
