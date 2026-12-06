import { expect, it, vi } from 'vitest';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { GoogleShared } from './shared';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: true } }));
vi.mock('./group', () => ({}));

it('quiesces Gmail metadata and files for one account without aborting another', async () => {
  const runs = new RunSlots();
  const metadata = new AbortController();
  const files = new AbortController();
  const other = new AbortController();
  runs.hold('gmail:account-a', metadata);
  runs.hold('gmail:files:account-a', files);
  runs.hold('gmail:account-b', other);
  const shared = new GoogleShared({ db: null, runs } as unknown as SourceContext);
  await shared.quiesce('gmail')('account-a');
  expect(metadata.signal.aborted).toBe(true);
  expect(files.signal.aborted).toBe(true);
  expect(other.signal.aborted).toBe(false);
});
