import { expect, it } from 'vitest';
import type { SourceContext } from '../context.js';
import type { GoogleShared } from './shared.js';
import { GoogleBoot } from './boot.js';

it('does not adopt or resume before the database is open', async () => {
  const shared = { ctx: { db: undefined } as SourceContext } as GoogleShared;
  const boot = new GoogleBoot(shared);
  expect(boot.ensureAdopted()).toBeUndefined();
  await expect(boot.resume('gmail')).resolves.toBeUndefined();
});
