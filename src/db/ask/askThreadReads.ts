import { page, type ReaderReads } from '../readerReads';
import {
  resolveAskThreadTarget,
  readAskThreadChatHistory,
  readAskThreadEmailHistory,
  inspectAskThreadContent,
} from './askThreadReader';

export const askThreadReads = {
  resolveAskThreadTarget: page(resolveAskThreadTarget),
  readAskThreadChatHistory: page(readAskThreadChatHistory),
  readAskThreadEmailHistory: page(readAskThreadEmailHistory),
  inspectAskThreadContent: page(inspectAskThreadContent),
} satisfies ReaderReads;
