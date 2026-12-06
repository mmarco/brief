/**
 * How main builds the Brief-managed local Ask model (self-contained-mac-install D5): the pinned Bonsai recipe, the
 * bundled Prism llama-server (llamaServerPathFor), `<userData>/models/bonsai`, the loopback health check and a free
 * loopback port. A dev build under BRIEF_LOCAL_ASK_MODEL_FIXTURE (the dev fixture port) swaps in a loopback fixture
 * file and a stub server; a packaged main process has no fixtures installed, so it always uses the real recipe.
 */
import { app } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BONSAI_MODEL } from '../shared/web/localAskModels.js';
import { probeLlamaServer, resolveLlamaCppUrl } from '../llm/providers/llamacpp.js';
import { devFixtures } from './devFixturePort.js';
import { isDevBuild } from './env.js';
import { freeLoopbackPort } from './freeLoopbackPort.js';
import { createLocalAskModel, llamaServerPathFor, spawnLlamaServer, type LocalAskModel } from './localAskModel.js';
import { createOwnedChildRecord } from './ownedChildRecord.js';

export function createMainLocalAskModel(opts: { userData: string; selected: () => boolean }): LocalAskModel {
  const fixture = devFixtures()?.localAskModelFixture?.() ?? null;
  const binaryPath =
    fixture?.binaryPath ??
    llamaServerPathFor({
      platform: process.platform,
      devBuild: isDevBuild(),
      projectDir: process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(),
      resourcesPath: process.resourcesPath,
    });
  // A crashed or force-quit Brief can leave its llama-server running: the record lets the next start end it.
  const record =
    binaryPath === null ? null : createOwnedChildRecord({ userData: opts.userData, name: 'llama-server', binaryPath });
  return createLocalAskModel({
    // No bundled server (Windows): the manager only reads the health check, as before.
    platform: binaryPath === null ? 'win32' : process.platform,
    recipe: fixture ? { ...BONSAI_MODEL, ...fixture, fileName: BONSAI_MODEL.fileName } : BONSAI_MODEL,
    allowLoopbackDownload: fixture !== null,
    modelDir: join(opts.userData, 'models', 'bonsai'),
    homeDir: homedir(),
    binaryPath: binaryPath ?? '',
    externalUrl: () =>
      fixture?.externalUrl ?? resolveLlamaCppUrl(null, { BRIEF_LLM_LLAMACPP_URL: process.env.BRIEF_LLM_LLAMACPP_URL }),
    // BRIEF_LLM_LLAMACPP_URL names a server the user runs: Brief reads its health and never replaces it.
    userManaged: !fixture?.externalUrl && Boolean(process.env.BRIEF_LLM_LLAMACPP_URL?.trim()),
    selected: opts.selected,
    probe: (baseUrl) => probeLlamaServer({ baseUrl }),
    spawn: (file, args, spawnOpts) => {
      const child = spawnLlamaServer(file, args, spawnOpts);
      record?.track(child);
      return child;
    },
    ...(record ? { beforeSpawn: () => record.reap() } : {}),
    freePort: freeLoopbackPort,
    env: () => process.env,
  });
}
