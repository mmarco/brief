let tail: Promise<void> = Promise.resolve();

/** One Messages store on this Mac: native sends run one part at a time. */
export function runImessageSendTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const turn = tail.then(async () => {
    signal.throwIfAborted();
    return work();
  });
  tail = turn
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => new Promise<void>((resolve) => setImmediate(resolve)));
  return turn;
}

export function quiesceImessageSendTurns(): Promise<void> {
  return tail;
}
