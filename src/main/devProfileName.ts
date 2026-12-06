/**
 * Brief-Dev.app opens the user's profile only because Electron names the app from the package.json beside its
 * entry ("brief"), and userData is `<appData>/<name>`. Launched on an entry with no package.json beside it
 * (out/main/index.js), the name falls back to "Electron" and the bundle would open
 * ~/Library/Application Support/Electron as if it were Brief's profile. Boot refuses that before the profile
 * opens, unless the launch named its own profile (`--user-data-dir`, as e2e does). Stock Electron launches
 * (Playwright, Windows dev) are not the bundle and are left alone.
 */
export class DevProfileNameError extends Error {
  constructor() {
    super(
      'Brief-Dev was launched under the name "Electron", so it would open the wrong profile. ' +
        'Start it with `npm run dev`, which launches it on the project folder.',
    );
    this.name = 'DevProfileNameError';
  }
}

export function assertDevProfileName(launch: { devBundle: boolean; appName: string; explicitUserData: boolean }): void {
  if (launch.devBundle && launch.appName === 'Electron' && !launch.explicitUserData) throw new DevProfileNameError();
}
