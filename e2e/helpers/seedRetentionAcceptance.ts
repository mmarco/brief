/** Closed-profile CLI used only by the Playwright test-process facade. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedOwnedRetentionLab } from './retentionAcceptanceSeed';
import type { Scenario } from './retentionAcceptance';

const root = process.argv[2];
const scenario = process.argv[3];
if (!root || !['two-accounts', 'drive-versions', 'private-work', 'legacy'].includes(scenario ?? ''))
  throw new Error('ws09-seed-arguments-invalid');
const lab = await seedOwnedRetentionLab(root, scenario as Scenario);
writeFileSync(join(lab.root, '.ws09-lab.json'), JSON.stringify(lab), { flag: 'wx' });
