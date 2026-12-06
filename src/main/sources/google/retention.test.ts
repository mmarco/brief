import { expect, it } from 'vitest';
import { RunSlots } from '../runSlots.js';
import type { SourceContext } from '../context.js';
import type { GoogleShared } from './shared.js';
import { GoogleRetention } from './retention.js';

it('quiesces only the selected account metadata and file slots', async () => {
  const runs = new RunSlots();
  const metadata = new AbortController(),
    files = new AbortController(),
    other = new AbortController();
  runs.hold('gmail:one', metadata);
  runs.hold('gmail:files:one', files);
  runs.hold('gmail:two', other);
  const shared = { ctx: { db: undefined, runs } as unknown as SourceContext } as GoogleShared;
  await new GoogleRetention(shared).quiesce('gmail')('one');
  expect(metadata.signal.aborted).toBe(true);
  expect(files.signal.aborted).toBe(true);
  expect(other.signal.aborted).toBe(false);
});

// Value: protects=a Disconnect during concurrent runs of one Google account cancels every one of them (show-import-progress D6); fails_when=quiesce stops aborting a sibling app's run now that each app has its own queue; why_new=runs of one account were never concurrent before; seam=none
it('Disconnect during concurrent Gmail and Drive runs cancels both and waits for them', async () => {
  const runs = new RunSlots();
  const gmail = new AbortController(),
    drive = new AbortController();
  const settled: string[] = [];
  const running = (name: string, abort: AbortController) =>
    new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => (settled.push(name), resolve())));
  runs.hold('gmail:g', gmail);
  void runs.track('gmail:g', running('gmail', gmail));
  runs.hold('google-drive:d', drive);
  void runs.track('google-drive:d', running('drive', drive));
  const shared = { ctx: { db: undefined, runs } as unknown as SourceContext } as GoogleShared;
  const retention = new GoogleRetention(shared);
  await Promise.all([retention.quiesce('gmail')('g'), retention.quiesce('google-drive')('d')]);
  expect([gmail.signal.aborted, drive.signal.aborted]).toEqual([true, true]);
  expect(settled.sort()).toEqual(['drive', 'gmail']);
});
