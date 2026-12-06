import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import { createAskHandlers } from './askHandlers';
import { createPeopleHandlers } from './people';
import { createRecordHandlers } from './records';
import type { SandboxRuntime } from './runtime';
import { createSearchHandlers } from './search';
import type { SandboxWorkspace } from './workspace';

/** One workspace powers records, Contacts, Search and Ask. */
export function createDomainHandlers(workspace: SandboxWorkspace, runtime: SandboxRuntime): PreviewHandlers {
  return {
    ...createRecordHandlers(workspace, runtime),
    ...createPeopleHandlers(workspace, runtime),
    ...createSearchHandlers(workspace, runtime),
    ...createAskHandlers(workspace, runtime),
  };
}
