/**
 * One chat-mark-read job as main runs it for the Chat and Inbox domains: the request resolves with the job the
 * worker accepted (its committed snapshot), every progress report reaches `onReport`, and a worker failure after
 * acceptance pauses the job and reports it. A refusal before acceptance rejects with its code.
 */
import type { Db } from '../../db/index';
import type { BackfillClient } from '../workers/backfill-client';
import { readErrorCode } from '../workers/reader-protocol';
import { getChatReadJob, pauseChatReadJob } from '../../db/chat/chatReadJobs';
import type { ChatReadJob } from '../../shared/web/chat';

export interface ChatReadJobDeps {
  db: () => Db | null | undefined;
  backfill: () => Pick<BackfillClient, 'chatMarkRead'>;
}

export function runChatReadJob(
  deps: ChatReadJobDeps,
  action: Parameters<BackfillClient['chatMarkRead']>[0],
  onReport: (job: ChatReadJob) => void,
): Promise<ChatReadJob> {
  return new Promise((resolve, reject) => {
    let accepted: string | null = null;
    const report = (job: ChatReadJob): void => {
      if (!accepted) {
        accepted = job.id;
        resolve(job);
      }
      onReport(job);
    };
    void deps
      .backfill()
      .chatMarkRead(action, report)
      .then(
        (job) => {
          if (!accepted) report(job);
        },
        (error) => {
          if (!accepted) {
            reject(new Error(readErrorCode(error)));
            return;
          }
          const db = deps.db();
          if (!db) return;
          pauseChatReadJob(db, accepted);
          const job = getChatReadJob(db, accepted);
          if (job) report(job);
        },
      );
  });
}
