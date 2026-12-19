import { sourceCards } from './cards';
import { sandboxBridge } from './bridge';
import { priorityActions } from './priorities';
import { createMessagingHandlers } from './messaging';
import { createDomainHandlers } from './handlers';
import { createWorkspace } from './workspace';
import { knowledgeHandlers } from './knowledge';
import { threadReaders } from './threadReaders';
import { attentionHandlers } from './attention';
import { reviewHandlers } from './review';
import { lifecycleHandlers } from './lifecycle';
import { sourceSettings } from './settings';
import { teamsHandlers } from './teams';
import type { SandboxRuntime } from './runtime';

export function createSandbox(runtime: SandboxRuntime, platform: 'darwin' | 'win32') {
  const workspace = createWorkspace();
  const handlers = {
    ...sourceCards(workspace, runtime),
    ...createDomainHandlers(workspace, runtime),
    ...createMessagingHandlers(workspace, runtime),
    ...sourceSettings(workspace, runtime),
    ...priorityActions(runtime),
    ...teamsHandlers(workspace, runtime),
  };
  Object.assign(
    handlers,
    reviewHandlers(workspace, runtime, { ...handlers }),
    knowledgeHandlers(workspace, runtime, handlers),
    lifecycleHandlers(workspace, runtime, handlers),
    threadReaders(workspace, runtime, handlers),
    attentionHandlers(workspace, runtime, handlers),
  );
  return { workspace, handlers, api: sandboxBridge(handlers, runtime, platform) };
}
