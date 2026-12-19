/**
 * Runs the last part of the personal sign-in step (scripts/personal-profiles/live.ts `recordProviderIds`) in a
 * vite-node child, because its database owners use Vite's raw SQL imports that Playwright cannot load:
 *
 *   node node_modules/vite-node/vite-node.mjs e2e/helpers/personalSignInRuntime.ts <stopped profile> <decisions file>
 *
 * The spec passes a stopped temporary test profile and a decisions file in the temporary folder.
 */
import { recordProviderIds } from '../../scripts/personal-profiles/live';

const [profileDir, decisionsFile] = process.argv.slice(2);
if (!profileDir || !decisionsFile) throw new Error('usage: personalSignInRuntime.ts <profile> <decisions file>');
recordProviderIds({ profileDir, decisionsFile, say: (line) => console.log(line) });
