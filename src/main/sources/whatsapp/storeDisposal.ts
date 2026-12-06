import { fixtureHelperOptions } from '../../devFixturePort.js';
import { rm } from 'node:fs/promises';
import { WacliClient, type WacliSpawnFn } from '../../../connectors/whatsapp/wacli-client.js';
import { whatsappStoreOwnership, WhatsappOwnershipPendingError } from '../../workers/whatsappWorkOwnership.js';

interface StoreDisposalDeps {
  binaryPath: string;
  storesRoot?: string;
  spawnFn?: WacliSpawnFn;
  fixtureEnv?: Record<string, string>;
}

const LOGOUT_TIMEOUT_MS = 25_000;

export async function disposeStore(
  deps: StoreDisposalDeps,
  storeDir: string,
  unlink = true,
  beforeRemove?: () => Promise<void>,
): Promise<boolean> {
  // Close admission and settle every owned child before reading the last
  // receipt. Logout can mutate the helper store, so preservation precedes it.
  await whatsappStoreOwnership.retire(storeDir);
  await beforeRemove?.();
  let confirmed = !unlink;
  if (unlink) {
    try {
      const client = new WacliClient({
        ...fixtureHelperOptions('wacli'),
        binaryPath: deps.binaryPath,
        storeDir,
        ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
        ...(deps.fixtureEnv ? { fixtureEnv: deps.fixtureEnv } : {}),
        ownership: {
          acquire: (dir, mode, signal, command) => {
            if (dir !== storeDir || mode !== 'exclusive' || command !== 'logout')
              throw new WhatsappOwnershipPendingError('store-retiring');
            return whatsappStoreOwnership.acquireRetiringLogout(dir, signal);
          },
        },
      });
      await client.logout({ signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS) });
      confirmed = true;
    } catch {
      /* offline, already unlinked, or no session: the store goes regardless */
    }
  }
  await rm(storeDir, { recursive: true, force: true });
  return confirmed;
}

/** Clear the admission fence only after the corresponding store row is forgotten. */
export async function clearReleasedStoreMarker(storeDir: string): Promise<void> {
  await rm(`${storeDir}.brief-retiring`, { force: true });
}
