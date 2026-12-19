/**
 * The item guard of every per-item read (make-source-imports-resilient D2, D3). A connector reads its items through
 * `readEach`: a `SourceItemError` of 1 item is tried once more after the pacer, and a second one sets the item aside.
 * Every other error ends the run as it does today. The run's `ItemFaultTally` decides when many failed items mean a
 * changed page or an outage, so that 1 odd item never stops a source and a real change still does.
 */
import { observeSourceRead } from '../../shared/node/sourceReadTrace';
import { createHash } from 'node:crypto';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { itemFault, outageCode } from '../../shared/web/sourceFailureCodes';
import { SourceItemError, SourceOutageError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import { canonical } from '../../source/fingerprint';

/** A changed page needs more than this many form failures of 1 kind... */
const FORM_FAILURES_MIN = 3;
/** ...and more than this share of the run's reads of that kind. */
const FORM_FAILURES_SHARE = 0.25;
/** This many transport failures in a row are an outage. */
const OUTAGE_RUN = 5;

/**
 * The counts of 1 run: for each item kind, the items read and the items that failed with a form fault, and the
 * transport failures in a row. The connector counts its reads with `read` (the elements of a list, or the items that
 * it gives to `readEach`), and asks `check` after each page.
 */
export class ItemFaultTally {
  private readonly reads = new Map<SetAsideKind, number>();
  private readonly formFailures = new Map<SetAsideKind, Set<string>>();
  private transportRun = 0;
  private lastTransportCode: string | null = null;

  read(kind: SetAsideKind, count = 1): void {
    this.reads.set(kind, (this.reads.get(kind) ?? 0) + count);
  }

  failed(kind: SetAsideKind, code: string, key: string): void {
    const fault = itemFault(code);
    if (fault === 'form') {
      const failed = this.formFailures.get(kind) ?? new Set<string>();
      failed.add(key);
      this.formFailures.set(kind, failed);
    }
    if (fault === 'transport') {
      this.transportRun += 1;
      this.lastTransportCode = code;
    }
  }

  /** An item read passed: it ends the run of transport failures. */
  passed(): void {
    this.transportRun = 0;
    this.lastTransportCode = null;
  }

  /**
   * Throws `BrowserNeedsUpdateError` when more than 3 items of 1 kind, and more than a quarter of the run's items of
   * that kind, failed with a form fault. Throws the `source` error of the code after 5 transport failures in a row.
   */
  check(): void {
    for (const [kind, keys] of this.formFailures) {
      const reads = this.reads.get(kind) ?? 0;
      if (keys.size > FORM_FAILURES_MIN && keys.size > reads * FORM_FAILURES_SHARE)
        throw new BrowserNeedsUpdateError(`items.${kind}`);
    }
    for (const [kind, count] of this.reads) {
      if (count > 0) observeSourceRead(`items.${kind}`);
    }
    if (this.transportRun >= OUTAGE_RUN && this.lastTransportCode !== null) {
      const outage = outageCode(this.lastTransportCode);
      if (outage !== undefined) throw new SourceOutageError(outage);
    }
  }
}

function notAborted(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}

/**
 * Reads each item with `read`, at most `parallel` at a time (default 1), and gives the results in the order of the
 * items. A `SourceItemError` is tried once more after the pacer. A second one gives a set-aside entry and no result,
 * is counted in the tally, and the tally is checked at once, so an outage or a changed page ends the call. Every
 * other error ends the call with that error. Count the items with `tally.read` before the call.
 *
 * `pageKey` is the checkpoint digest of the page. An item with no id is set aside as `page:<pageKey>:<index>`.
 */
export async function readEach<I, R>(
  items: readonly I[],
  read: (item: I) => Promise<R>,
  o: { tally: ItemFaultTally; pacer: Pacer; signal?: AbortSignal; parallel?: number; pageKey?: string },
): Promise<{ results: Array<{ item: I; value: R }>; setAside: SetAsideItem[] }> {
  const values = new Array<{ value: R } | undefined>(items.length);
  const asides = new Array<SetAsideItem | undefined>(items.length);
  const pacerSignal = o.signal ?? new AbortController().signal;
  let next = 0;
  let stop: { error: unknown } | null = null;

  const readOne = async (index: number): Promise<void> => {
    const item = items[index] as I;
    try {
      values[index] = { value: await read(item) };
      o.tally.passed();
      return;
    } catch (error) {
      if (!(error instanceof SourceItemError)) throw error;
    }
    await o.pacer.beforeRequest(pacerSignal);
    notAborted(o.signal);
    if (stop) return;
    try {
      values[index] = { value: await read(item) };
      o.tally.passed();
    } catch (error) {
      if (!(error instanceof SourceItemError)) throw error;
      asides[index] = {
        kind: error.itemKind,
        key: error.itemKey ?? `page:${o.pageKey ?? 'read'}:${index}`,
        ...(error.containerKey !== undefined ? { containerKey: error.containerKey } : {}),
        code: error.code,
      };
      o.tally.failed(error.itemKind, error.code, asides[index]!.key);
      o.tally.check();
    }
  };

  const worker = async (): Promise<void> => {
    while (!stop && next < items.length) {
      const index = next++;
      try {
        notAborted(o.signal);
        await readOne(index);
      } catch (error) {
        stop ??= { error };
      }
    }
  };

  const width = Math.max(1, Math.min(Math.trunc(o.parallel ?? 1), items.length));
  await Promise.all(Array.from({ length: width }, worker));
  if (stop) throw (stop as { error: unknown }).error;

  const results: Array<{ item: I; value: R }> = [];
  const setAside: SetAsideItem[] = [];
  items.forEach((item, index) => {
    const value = values[index];
    if (value) results.push({ item, value: value.value });
    const aside = asides[index];
    if (aside) setAside.push(aside);
  });
  return { results, setAside };
}

/**
 * A digest of the stable fields of 1 raw entry that has no usable id (review S5). The caller removes the fields that
 * change between reads (a label, a change time) first. The same entry then gives the same `page:` key at each read,
 * wherever its page and its place are.
 */
export function entryDigest(stable: unknown): string {
  return createHash('sha256')
    .update(canonical(stable ?? null))
    .digest('hex')
    .slice(0, 16);
}
