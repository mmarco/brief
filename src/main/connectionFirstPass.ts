/** Release only the extra startup hold. Late checks retain their ordinary leases and deadlines. */
export async function waitForFirstPass(attempts: readonly Promise<unknown>[], signal: AbortSignal): Promise<void> {
  if (signal.aborted || !attempts.length) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, 10_000);
    signal.addEventListener('abort', finish, { once: true });
    void Promise.allSettled(attempts).then(finish);
  });
}
