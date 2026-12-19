/**
 * Cleanup for specs that own a temporary profile, such as the real-profile copies of the `real` project.
 *
 * A `finally` that throws replaces the error of the test body: an `rmSync` that failed with ENOTEMPTY once hid a
 * search-status timeout. `cleanUpSpec` keeps the body's error, and still fails a passing spec whose cleanup failed.
 *
 *   let failed = false;
 *   try { ... } catch (error) { failed = true; throw error; }
 *   finally { await cleanUpSpec(failed, () => app?.close(), () => removeTempDir(dir)); }
 */
import { rmSync } from 'node:fs';

/**
 * Remove a spec's temporary directory. For a moment after the app exits, its remaining processes can still write
 * into the profile, which makes a recursive remove fail with ENOTEMPTY; Node retries that, and EBUSY, here.
 */
export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

/**
 * Run cleanup steps in order and stop at the first that fails, so an app that did not exit keeps its profile. When the
 * body failed, a cleanup failure is only reported; when it passed, the cleanup failure fails the spec.
 */
export async function cleanUpSpec(bodyFailed: boolean, ...steps: Array<() => unknown>): Promise<void> {
  for (const step of steps)
    try {
      await step();
    } catch (error) {
      if (!bodyFailed) throw error;
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[spec cleanup] also failed after the test failed: ${message}`);
      return;
    }
}
