import type { Db } from '../index';
import { detailsForKey, readFileEvidence } from '../fileIndex/read';
import { count, page } from '../readerReads';
import {
  inspectKnowledge,
  inspectKnowledgeFile,
  knowledgeAttachmentDetail,
  knowledgeChatHistory,
  knowledgeEmailHistory,
  knowledgeGeneration,
  knowledgeSources,
  listKnowledge,
  resolveKnowledgeAttachment,
} from './knowledgeReads';

function scoped<A extends unknown[], R>(read: (db: Db, ...args: A) => R) {
  return (db: Db, generation: string, ...args: A): R =>
    db.transaction(() => {
      if (knowledgeGeneration(db) !== generation) throw new Error('invalid-knowledge-scope');
      return read(db, ...args);
    })();
}

export const listScopedKnowledge = scoped(listKnowledge);
export const knowledgeReads = {
  listKnowledge: page(listScopedKnowledge),
  knowledgeSources: count(scoped(knowledgeSources)),
  inspectKnowledge: page(scoped(inspectKnowledge)),
  inspectKnowledgeFile: page(scoped(inspectKnowledgeFile)),
  inspectFilePage: page(scoped(detailsForKey)),
  resolveFileMatch: page(
    scoped(
      (db, id: string, revision: string, number: number) => readFileEvidence(db, id, revision, number)?.key ?? null,
    ),
  ),
  resolveKnowledgeAttachment: page(scoped(resolveKnowledgeAttachment)),
  knowledgeChatHistory: page(scoped(knowledgeChatHistory)),
  knowledgeEmailHistory: page(scoped(knowledgeEmailHistory)),
  knowledgeAttachmentDetail: page(scoped(knowledgeAttachmentDetail)),
};
