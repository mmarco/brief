import { brief } from './brief';
import type {
  AskThreadSelection,
  AskThreadChatHistoryRequest,
  AskThreadEmailHistoryRequest,
  AskThreadInspectionRequest,
} from '../../../shared/web/askThreadReader';

/** The local inspection bridge never participates in Ask's model session. */
export const askThreadBridge = {
  resolve: (selection: AskThreadSelection, lane: 'foreground' | 'background' = 'foreground') =>
    (lane === 'background' ? brief('background') : brief()).resolveAskThreadTarget(selection),
  chat: (request: AskThreadChatHistoryRequest, lane: 'foreground' | 'background' = 'foreground') =>
    (lane === 'background' ? brief('background') : brief()).readAskThreadChatHistory(request),
  email: (request: AskThreadEmailHistoryRequest, lane: 'foreground' | 'background' = 'foreground') =>
    (lane === 'background' ? brief('background') : brief()).readAskThreadEmailHistory(request),
  inspect: (request: AskThreadInspectionRequest, lane: 'foreground' | 'background' = 'foreground') =>
    (lane === 'background' ? brief('background') : brief()).inspectAskThreadContent(request),
};
