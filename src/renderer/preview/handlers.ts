import type { PreviewHandlers } from './bridge.js';
import { detailHandlers } from './data/details.js';
import { effectHandlers } from './data/effects.js';
import { inboxHandlers } from './data/inbox.js';
import { peopleHandlers } from './data/people.js';
import { priorityHandlers } from './data/priorities.js';
import { replyHandlers } from './data/replies.js';
import { settingsHandlers } from './data/settings.js';
import { shellHandlers } from './data/shell.js';
import { sourceHandlers } from './data/sources.js';
import { threadHandlers } from './data/threads.js';

/** Every preview answer, merged from the per-screen modules. */
export const previewHandlers: PreviewHandlers = {
  ...shellHandlers,
  ...sourceHandlers,
  ...inboxHandlers,
  ...detailHandlers,
  ...threadHandlers,
  ...effectHandlers,
  ...peopleHandlers,
  ...priorityHandlers,
  ...replyHandlers,
  ...settingsHandlers,
};
